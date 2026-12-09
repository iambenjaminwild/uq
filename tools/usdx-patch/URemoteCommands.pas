{*
 * Remote command bridge for external integrations (e.g. UltraQueue).
 *
 * Polls for a usdx-command.ucmd file in the songs root (same place the
 * now-playing reporter writes). The file is plain key=value lines so no JSON
 * parser is needed:
 *
 *   action=play
 *   artist=...
 *   title=...
 *
 * On action=play the matching song is selected and the sing screen opened,
 * exactly as if it had been picked in the song browser. The file is deleted
 * after it has been read, so each command runs once.
 *}
unit URemoteCommands;

interface
{$IFDEF FPC}
  {$MODE Delphi}
{$ENDIF}

uses
  UPath;

procedure PollRemoteCommands;

{ Writes the score-screen results (names, scores, golden notes, ratings) into
  the now-playing state file so UltraQueue can show them instantly. Called
  from TScreenScore.OnShow. }
procedure ReportScoreResult;

{ Songs root the bridge files live in (PATH_NONE when unknown). }
function RemoteSongsDir: IPath;

{ Number of UltraQueue players in the last synced roster (0 = none). }
var UqRosterCount: integer;

{ Join info from usdx-join.txt (written by UltraQueue): the URL the QR code
  points at and the rotating room code guests type to join. Empty when the
  file is absent. }
var UqJoinUrl, UqJoinCode: UTF8String;

{ True when UltraQueue requires the room code for new players — the name
  screen keeps the join card up even in manual mode then. }
var UqJoinGate: boolean;

implementation

uses
  Classes,
  md5,
  SDL2,
  SysUtils,
  UAvatars,
  UDisplay,
  UGraphic,
  UIni,
  ULog,
  UMusic,
  UNowPlaying,
  URecord,
  UNote,
  UPathUtils,
  UScreenSingController,
  UScreenSong,
  USong,
  USongs;

const
  COMMAND_FILE_NAME = 'usdx-command.ucmd';
  PLAYERS_FILE_NAME = 'usdx-players.txt';
  JOIN_FILE_NAME = 'usdx-join.txt';
  TONIGHT_FILE_NAME = 'usdx-tonight.upl';
  POLL_INTERVAL_MS = 500;

var
  CachedCommandFile: IPath = nil;
  CachedPlayersFile: IPath = nil;
  CachedJoinFile: IPath = nil;
  CachedTonightFile: IPath = nil;
  LastTonightStamp: TDateTime = 0;
  LastPollTicks: cardinal = 0;
  LastPlayersStamp: TDateTime = 0;
  LastJoinStamp: TDateTime = 0;
  LastScreenName: UTF8String = '';

function CommandPathFor(const SongDir: IPath): IPath;
var
  I, BestLen: integer;
  P, Abs: IPath;
begin
  Result := PATH_NONE();
  BestLen := -1;
  if (SongPaths = nil) or (SongDir = nil) or SongDir.Equals(PATH_NONE()) then
    Exit;

  Abs := SongDir.GetAbsolutePath();
  for I := 0 to SongPaths.Count - 1 do
  begin
    P := SongPaths[I] as IPath;
    if Abs.IsChildOf(P, false) and (Length(P.ToNative) > BestLen) then
    begin
      BestLen := Length(P.ToNative);
      Result := P;
    end;
  end;

  if not Result.Equals(PATH_NONE()) then
    Result := Result.Append(COMMAND_FILE_NAME);
end;

function CommandFilePath: IPath;
var
  I: integer;
begin
  Result := PATH_NONE();
  if CatSongs = nil then
    Exit;
  for I := 0 to High(CatSongs.Song) do
  begin
    Result := CommandPathFor(CatSongs.Song[I].Path);
    if not Result.Equals(PATH_NONE()) then
      Exit;
  end;
end;

function FoldUtf8(const S: UTF8String): WideString;
begin
  Result := LowerCase(Trim(UTF8Decode(S)));
end;

function FindSongIndex(const Artist, Title: UTF8String): integer;
var
  I: integer;
  WantArtist, WantTitle, HaveArtist, HaveTitle: WideString;
begin
  Result := -1;
  WantArtist := FoldUtf8(Artist);
  WantTitle := FoldUtf8(Title);
  if (WantArtist = '') and (WantTitle = '') then
    Exit;

  for I := 0 to High(CatSongs.Song) do
  begin
    HaveArtist := FoldUtf8(CatSongs.Song[I].Artist);
    HaveTitle := FoldUtf8(CatSongs.Song[I].Title);
    if ((WantArtist <> '') and (WantTitle <> '')) then
    begin
      if (HaveArtist = WantArtist) and (HaveTitle = WantTitle) then
      begin
        Result := I;
        Exit;
      end;
    end
    else if (WantArtist <> '') and (Pos(WantArtist, HaveArtist) > 0) then
    begin
      Result := I;
      Exit;
    end
    else if (WantTitle <> '') and (Pos(WantTitle, HaveTitle) > 0) then
    begin
      Result := I;
      Exit;
    end;
  end;
end;

function AvatarHashExists(const Hash: string): boolean;
var
  I: integer;
begin
  Result := false;
  for I := Low(AvatarsMD5) to High(AvatarsMD5) do
    if AvatarsMD5[I] = Hash then
    begin
      Result := true;
      Exit;
    end;
end;

function SanitizeAvatarFileName(const Raw: UTF8String): UTF8String;
var
  I, Start, Len: integer;
  B: Byte;
  Ok: boolean;
begin
  Result := '';
  Len := Length(Raw);
  I := Len;
  while (I > 0) and (Raw[I] <> '/') and (Raw[I] <> '\') do Dec(I);
  Start := I + 1;
  Ok := (Start <= Len);
  for I := Start to Len do
  begin
    B := Byte(Raw[I]);
    if not (((B >= 65) and (B <= 90)) or ((B >= 97) and (B <= 122)) or
            ((B >= 48) and (B <= 57)) or (B = 46) or (B = 95) or (B = 45)) then
    begin
      Ok := false;
      Break;
    end;
  end;
  if Ok then
  begin
    Result := Copy(Raw, Start, Len - Start + 1);
    if (Pos('.', Result) = 0) or (Length(Result) > 200) then
      Result := '';
  end;
end;

function AvatarExtSupported(const FileName: UTF8String): boolean;
var
  Ext: UTF8String;
begin
  Ext := LowerCase(ExtractFileExt(FileName));
  Result := (Ext = '.jpg') or (Ext = '.jpeg') or (Ext = '.png') or (Ext = '.webp');
end;

{ Copies Src into the first writable USDX avatar directory as
  "ultraqueue-p<slot+1>.<ext>". Returns the destination path or PATH_NONE. }
function InstallAvatarFile(const Src: IPath; const Slot: integer): IPath;
var
  I: integer;
  Ext: UTF8String;
  Dest: IPath;
  Copied: boolean;
begin
  Result := PATH_NONE();
  if (AvatarsPaths = nil) or (AvatarsPaths.Count = 0) or Src.Equals(PATH_NONE()) then
    Exit;
  if not FileExists(Src.ToNative) then
  begin
    Log.LogWarn('RemoteCommands: avatar file not found: ' + Src.ToUTF8, 'URemote');
    Exit;
  end;

  Ext := LowerCase(ExtractFileExt(Src.ToUTF8));
  if (Ext <> '.jpg') and (Ext <> '.jpeg') and (Ext <> '.png') and (Ext <> '.webp') then
    Exit;

  Copied := false;
  for I := 0 to AvatarsPaths.Count - 1 do
  begin
    Dest := (AvatarsPaths[I] as IPath).Append(UTF8Decode('ultraqueue-p' + IntToStr(Slot + 1) + Ext));
    try
      if Src.CopyFile(Dest, false) then
      begin
        Result := Dest;
        Copied := true;
        Break;
      end;
    except
      on E: Exception do
        Log.LogWarn('RemoteCommands: avatar copy failed: ' + E.Message, 'URemote');
    end;
  end;
  if not Copied or Result.Equals(PATH_NONE()) or (not FileExists(Result.ToNative)) then
    Result := PATH_NONE();
end;

{ Computes the content MD5 USDX uses to identify an avatar file and registers
  it in the runtime avatar list so the name screen picker can resolve it. }
function RegisterAvatarHash(const AvatarFile: IPath): string;
var
  Len: integer;
  Hash: string;
begin
  Result := '';
  if AvatarFile.Equals(PATH_NONE()) then
    Exit;
  Hash := UpperCase(MD5Print(MD5File(AvatarFile.ToNative)));
  if not AvatarHashExists(Hash) then
  begin
    Len := Length(AvatarsList);
    SetLength(AvatarsList, Len + 1);
    SetLength(AvatarsMD5, Len + 1);
    AvatarsList[Len] := AvatarFile;
    AvatarsMD5[Len] := Hash;
  end;
  Result := Hash;
end;

{ Installs an avatar image dropped next to the command file into USDX's avatar
  directory and points player slot 0's avatar at it. avatar= (empty) clears. }
procedure ApplyAvatar(const CommandFile: IPath; const AvatarParam: UTF8String; HasKey: boolean);
var
  Name: UTF8String;
  Src, Dest: IPath;
  Hash: string;
begin
  if not HasKey or (AvatarsPaths = nil) or (AvatarsPaths.Count = 0) then
    Exit;

  if AvatarParam = '' then
  begin
    Ini.PlayerAvatar[0] := '';
    Ini.SavePlayerAvatars;
    if Assigned(NoAvatarTexture[1]) then
      AvatarPlayerTextures[1] := NoAvatarTexture[1];
    Exit;
  end;

  Name := SanitizeAvatarFileName(AvatarParam);
  if (Name = '') or (not AvatarExtSupported(Name)) then
  begin
    Log.LogWarn('RemoteCommands: unusable avatar name "' + AvatarParam + '"', 'URemote');
    Exit;
  end;

  Src := CommandFile.GetParent().Append(UTF8Decode(Name));
  Dest := InstallAvatarFile(Src, 0);
  if Dest.Equals(PATH_NONE()) then
  begin
    Log.LogWarn('RemoteCommands: could not install avatar ' + Name, 'URemote');
    Exit;
  end;

  Hash := RegisterAvatarHash(Dest);
  Ini.PlayerAvatar[0] := Hash;
  Ini.SavePlayerAvatars;
  AvatarPlayerTextures[1] := Avatars.AddAvatar(Dest).GetTexture;
  Log.LogInfo('RemoteCommands: avatar set for player 1 (' + Name + ')', 'URemote');
end;

{ Rating tier for a total score — same thresholds as TScreenScore.ShowRating:
  0 Tone Deaf, 1 Amateur, 2 Wannabe, 3 Hopeful, 4 Rising Star, 5 Lead Singer,
  6 Superstar, 7 Ultrastar. }
function ScoreRating(const Score: integer): integer;
begin
  if Score >= 9010 then Result := 7
  else if Score >= 8510 then Result := 6
  else if Score >= 7510 then Result := 5
  else if Score >= 6010 then Result := 4
  else if Score >= 5010 then Result := 3
  else if Score >= 4010 then Result := 2
  else if Score >= 2010 then Result := 1
  else Result := 0;
end;

procedure ReportScoreResult;
var
  P: integer;
  Lines: UTF8String;
begin
  Lines := '';
  for P := 0 to PlayersPlay - 1 do
  begin
    if P >= Length(Player) then Break;
    Lines := Lines +
      'p' + IntToStr(P + 1) + 'name=' + Player[P].Name + #10 +
      'p' + IntToStr(P + 1) + 'score=' + IntToStr(Player[P].ScoreTotalInt) + #10 +
      'p' + IntToStr(P + 1) + 'golden=' + IntToStr(Player[P].ScoreGoldenInt) + #10 +
      'p' + IntToStr(P + 1) + 'line=' + IntToStr(Player[P].ScoreLineInt) + #10 +
      'p' + IntToStr(P + 1) + 'rating=' + IntToStr(ScoreRating(Player[P].ScoreTotalInt)) + #10;
  end;
  UNowPlaying.ReportNowPlayingResult(Lines);
end;

procedure ExecuteCommand(const Content: UTF8String; const CommandFile: IPath);
var
  Lines: TStringList;
  Action, Artist, Title, TsStr, P1Name, P2Name, AvatarParam, LevelStr, CountStr: UTF8String;
  HasAvatar: boolean;
  SongIndex, I, Level, Count, Pool: integer;
  DuetIdx: array of integer;
  Ts, NowEpoch: Int64;
begin
  Lines := TStringList.Create;
  try
    Lines.Text := UTF8Decode(Content);
    Action := UTF8Encode(Lines.Values['action']);
    Artist := UTF8Encode(Lines.Values['artist']);
    Title := UTF8Encode(Lines.Values['title']);
    TsStr := UTF8Encode(Lines.Values['ts']);
    P1Name := UTF8Encode(Lines.Values['p1']);
    P2Name := UTF8Encode(Lines.Values['p2']);
    HasAvatar := Lines.IndexOfName('avatar') >= 0;
    AvatarParam := UTF8Encode(Lines.Values['avatar']);
    LevelStr := UTF8Encode(Lines.Values['level']);
    CountStr := UTF8Encode(Lines.Values['count']);
  finally
    Lines.Free;
  end;

  // ignore commands older than 2 minutes (e.g. left behind while USDX was closed)
  Val(TsStr, Ts, I);
  NowEpoch := Trunc((Now - 25569.0) * 86400.0);
  if (Ts > 0) and (Abs(NowEpoch - Ts) > 120) then
  begin
    Log.LogWarn('RemoteCommands: ignoring stale command (age ' + IntToStr(Abs(NowEpoch - Ts)) + 's)', 'URemote');
    Exit;
  end;

  if SameText(Action, 'play') then
  begin
    SongIndex := FindSongIndex(Artist, Title);
    if SongIndex < 0 then
    begin
      Log.LogWarn('RemoteCommands: no song found for "' + Artist + ' - ' + Title + '"', 'URemote');
      Exit;
    end;
    // optional player names: p1/p2 set the USDX player slots so scores are
    // recorded under the UltraQueue player's name (and the name screen's
    // defaults are updated for subsequent manual sings)
    if (P1Name <> '') or (P2Name <> '') then
    begin
      if Length(Player) < PlayersPlay then
        SetLength(Player, PlayersPlay);
      if (P1Name <> '') and (Length(Player) >= 1) then
      begin
        Player[0].Name := P1Name;
        if Length(Ini.Name) >= 1 then Ini.Name[0] := P1Name;
      end;
      if (P2Name <> '') and (Length(Player) >= 2) then
      begin
        Player[1].Name := P2Name;
        if Length(Ini.Name) >= 2 then Ini.Name[1] := P2Name;
      end;
      Ini.SaveNames;
    end;

    ApplyAvatar(CommandFile, AvatarParam, HasAvatar);

    CatSongs.Selected := SongIndex;
    if Assigned(Display) and Assigned(Display.CurrentScreen) then
      Display.FadeTo(@ScreenSing);
    Log.LogInfo('RemoteCommands: playing "' + Artist + ' - ' + Title + '"', 'URemote');
  end
  else if SameText(Action, 'stop') then
  begin
    if Assigned(Display) and Assigned(Display.CurrentScreen) and
       (Display.CurrentScreen = @ScreenSing) then
      Display.FadeTo(@ScreenSong);
    Log.LogInfo('RemoteCommands: stop requested', 'URemote');
  end
  else if SameText(Action, 'pause') then
  begin
    // ScreenSing.Pause toggles pause mode (music + video + lyrics timer)
    if Assigned(Display) and Assigned(Display.CurrentScreen) and
       (Display.CurrentScreen = @ScreenSing) and Assigned(ScreenSing) then
    begin
      ScreenSing.Pause;
      Log.LogInfo('RemoteCommands: pause toggled', 'URemote');
    end;
  end
  else if SameText(Action, 'skip') then
  begin
    // jump straight to the score screen with whatever points were sung
    if Assigned(Display) and Assigned(Display.CurrentScreen) and
       (Display.CurrentScreen = @ScreenSing) then
    begin
      Display.FadeTo(@ScreenScore);
      Log.LogInfo('RemoteCommands: skipped to score screen', 'URemote');
    end;
  end
  else if SameText(Action, 'continue') then
  begin
    // leave the score screen back to the song browser (auto-skip)
    if Assigned(Display) and Assigned(Display.CurrentScreen) and
       (Display.CurrentScreen = @ScreenScore) then
    begin
      Display.FadeTo(@ScreenSong);
      Log.LogInfo('RemoteCommands: continue past score screen', 'URemote');
    end;
  end
  else if SameText(Action, 'volume') then
  begin
    Level := StrToIntDef(LevelStr, -1);
    if (Level >= 0) and (Level <= 100) then
    begin
      SetAudioVolumePercent(Level);
      Log.LogInfo('RemoteCommands: volume set to ' + IntToStr(Level), 'URemote');
    end;
  end
  else if SameText(Action, 'medley') then
  begin
    // start a medley round from the song browser: count= picks how many
    // songs (default 5), built from calculated medley ranges so every song
    // qualifies even without MEDLEY tags
    if Assigned(Display) and Assigned(Display.CurrentScreen) and
       (Display.CurrentScreen = @ScreenSong) and Assigned(ScreenSong) then
    begin
      Count := StrToIntDef(CountStr, 5);
      if Count < 1 then Count := 1;
      ScreenSong.StartMedley(Count, msCalculated);
      Log.LogInfo('RemoteCommands: medley started (' + IntToStr(Count) + ' songs)', 'URemote');
    end;
  end
  else if SameText(Action, 'duetshuffle') then
  begin
    // pick a random duet and play it immediately — needs at least 2 singers
    Pool := 0;
    SetLength(DuetIdx, 0);
    for I := 0 to High(CatSongs.Song) do
      if CatSongs.Song[I].isDuet and not CatSongs.Song[I].Main then
      begin
        SetLength(DuetIdx, Pool + 1);
        DuetIdx[Pool] := I;
        Inc(Pool);
      end;
    if Pool > 0 then
    begin
      CatSongs.Selected := DuetIdx[Random(Pool)];
      if Assigned(Display) and Assigned(Display.CurrentScreen) then
        Display.FadeTo(@ScreenSing);
      Log.LogInfo('RemoteCommands: duet shuffle -> "' +
        CatSongs.Song[CatSongs.Selected].Artist + ' - ' +
        CatSongs.Song[CatSongs.Selected].Title + '"', 'URemote');
    end
    else
      Log.LogWarn('RemoteCommands: no duet songs in library', 'URemote');
  end
  else if SameText(Action, 'party') then
  begin
    // open the party setup screen (classic mode; tournament needs the
    // tournament options screen — action=tournament)
    if Assigned(Display) and Assigned(Display.CurrentScreen) then
      Display.FadeTo(@ScreenPartyOptions);
    Log.LogInfo('RemoteCommands: party screen requested', 'URemote');
  end
  else if SameText(Action, 'tournament') then
  begin
    if Assigned(Display) and Assigned(Display.CurrentScreen) then
      Display.FadeTo(@ScreenPartyTournamentOptions);
    Log.LogInfo('RemoteCommands: tournament screen requested', 'URemote');
  end
  else if SameText(Action, 'deck') then
  begin
    // highlight a song in the browser without starting it ("on deck")
    SongIndex := FindSongIndex(Artist, Title);
    if (SongIndex >= 0) and Assigned(Display) and Assigned(Display.CurrentScreen) and
       (Display.CurrentScreen = @ScreenSong) and Assigned(ScreenSong) then
    begin
      CatSongs.Selected := SongIndex;
      ScreenSong.SelectSong(SongIndex);
      Log.LogInfo('RemoteCommands: deck highlight "' + Artist + ' - ' + Title + '"', 'URemote');
    end;
  end
  else if SameText(Action, 'start') then
  begin
    // start the highlighted (or named) song straight from the phone — the
    // host never touches the keyboard. artist=/title= are optional: without
    // them whatever is currently selected (e.g. after action=deck) starts.
    // Respects Ini.OnSongClick so player-name selection still appears when
    // the build is configured for it.
    if Assigned(Display) and Assigned(Display.CurrentScreen) and
       (Display.CurrentScreen = @ScreenSong) and Assigned(ScreenSong) then
    begin
      if (Artist <> '') or (Title <> '') then
      begin
        SongIndex := FindSongIndex(Artist, Title);
        if SongIndex >= 0 then
        begin
          CatSongs.Selected := SongIndex;
          ScreenSong.SelectSong(SongIndex);
        end;
      end;
      if ScreenSong.Mode = smNormal then
      begin
        case Ini.OnSongClick of
          1: ScreenSong.SelectPlayers;
          else ScreenSong.StartSong;
        end;
        Log.LogInfo('RemoteCommands: start "' +
          CatSongs.Song[CatSongs.Selected].Artist + ' - ' +
          CatSongs.Song[CatSongs.Selected].Title + '"', 'URemote');
      end
      else
        Log.LogWarn('RemoteCommands: start ignored — song screen not in normal mode', 'URemote');
    end;
  end;
end;

{ Reads usdx-players.txt (written by UltraQueue): one "slot|name|avatar|color"
  line per player. Maps the UltraQueue roster onto USDX's player slots so the
  name screen shows UQ players with their avatars and colours. }
procedure ApplyPlayersRoster(const Content: UTF8String; const Dir: IPath);
var
  Lines: TStringList;
  I, P1, P2, P3, Slot, Idx, ColorIdx, Applied: integer;
  Line, SlotStr, NameW, AvatarW, ColorStr: WideString;
  AvatarSrc, AvatarDest: IPath;
  Hash: string;
begin
  Lines := TStringList.Create;
  try
    Lines.Text := UTF8Decode(Content);
    Applied := 0;
    for I := 0 to Lines.Count - 1 do
    begin
      Line := Trim(Lines[I]);
      if (Line = '') or (Line[1] = '#') then
        Continue;
      P1 := Pos('|', Line);
      if P1 = 0 then Continue;
      P2 := P1 + Pos('|', Copy(Line, P1 + 1, MaxInt));
      if P2 <= P1 then Continue;
      P3 := P2 + Pos('|', Copy(Line, P2 + 1, MaxInt));
      if P3 <= P2 then Continue;

      SlotStr := Trim(Copy(Line, 1, P1 - 1));
      NameW := Trim(Copy(Line, P1 + 1, P2 - P1 - 1));
      AvatarW := Trim(Copy(Line, P2 + 1, P3 - P2 - 1));
      ColorStr := Trim(Copy(Line, P3 + 1, MaxInt));

      Slot := StrToIntDef(UTF8Encode(SlotStr), 0);
      if (Slot < 1) or (Slot > UIni.IMaxPlayerCount) then Continue;
      Idx := Slot - 1;
      Applied := Applied + 1;

      if (Idx < Length(Ini.Name)) and (NameW <> '') then
        Ini.Name[Idx] := UTF8Encode(NameW);

      ColorIdx := StrToIntDef(UTF8Encode(ColorStr), 0);
      if (ColorIdx >= 1) and (ColorIdx <= 16) and (Idx < Length(Ini.PlayerColor)) then
      begin
        Ini.PlayerColor[Idx] := ColorIdx;
        Ini.SingColor[Idx] := ColorIdx;
      end;

      if AvatarW <> '' then
      begin
        AvatarSrc := Dir.Append(AvatarW);
        AvatarDest := InstallAvatarFile(AvatarSrc, Idx);
        if not AvatarDest.Equals(PATH_NONE()) then
        begin
          Hash := RegisterAvatarHash(AvatarDest);
          Ini.PlayerAvatar[Idx] := Hash;
          AvatarPlayerTextures[Slot] := Avatars.AddAvatar(AvatarDest).GetTexture;
        end;
      end
      else
      begin
        Ini.PlayerAvatar[Idx] := '';
        if Assigned(NoAvatarTexture[Slot]) then
          AvatarPlayerTextures[Slot] := NoAvatarTexture[Slot];
      end;
    end;

    // clear slots beyond the roster so players who left UltraQueue don't
    // linger in USDX's slots with stale names/avatars
    for Idx := Applied to UIni.IMaxPlayerCount - 1 do
    begin
      if Idx < Length(Ini.Name) then
        Ini.Name[Idx] := UTF8Encode('Player' + IntToStr(Idx + 1));
      if Idx < Length(Ini.PlayerAvatar) then
        Ini.PlayerAvatar[Idx] := '';
    end;

    UqRosterCount := Applied;
    if Applied > 0 then
    begin
      Ini.SaveNames;
      Ini.SavePlayerColors;
      Ini.SavePlayerAvatars;
      Log.LogInfo('RemoteCommands: synced ' + IntToStr(Applied) + ' players from UltraQueue', 'URemote');
    end;
  finally
    Lines.Free;
  end;
end;

function PlayersFileStamp(const F: IPath): TDateTime;
var
  SR: TSearchRec;
begin
  Result := 0;
  if F.Equals(PATH_NONE()) then
    Exit;
  if FindFirst(F.ToNative, faAnyFile, SR) = 0 then
  begin
    Result := SR.Time;
    FindClose(SR);
  end;
end;

procedure PollPlayersFile;
var
  Stamp: TDateTime;
  FS: TFileStream;
  Buf: UTF8String;
  Dir: IPath;
begin
  if CachedPlayersFile = nil then
  begin
    if CachedCommandFile = nil then
      CachedCommandFile := CommandFilePath;
    if (CachedCommandFile = nil) or CachedCommandFile.Equals(PATH_NONE()) then
      Exit;
    CachedPlayersFile := CachedCommandFile.GetParent().Append(PLAYERS_FILE_NAME);
  end;
  if CachedPlayersFile.Equals(PATH_NONE()) then
    Exit;

  Stamp := PlayersFileStamp(CachedPlayersFile);
  if (Stamp = 0) or (Stamp = LastPlayersStamp) then
    Exit;
  LastPlayersStamp := Stamp;

  try
    FS := TFileStream.Create(CachedPlayersFile.ToNative, fmOpenRead or fmShareDenyNone);
    try
      SetLength(Buf, FS.Size);
      if FS.Size > 0 then
        FS.Read(PAnsiChar(Buf)^, FS.Size);
    finally
      FS.Free;
    end;
    Dir := CachedPlayersFile.GetParent();
    if Length(Buf) > 0 then
      ApplyPlayersRoster(Buf, Dir);
  except
    on E: Exception do
      Log.LogWarn('RemoteCommands players poll failed: ' + E.Message, 'URemote');
  end;
end;

{ Reads usdx-join.txt ("url=…"/"code=…" lines, written by UltraQueue) into
  the UqJoinUrl/UqJoinCode globals the name screen renders. }
procedure PollJoinFile;
var
  Stamp: TDateTime;
  FS: TFileStream;
  Buf: UTF8String;
  Lines: TStringList;
begin
  if CachedJoinFile = nil then
  begin
    if CachedCommandFile = nil then
      CachedCommandFile := CommandFilePath;
    if (CachedCommandFile = nil) or CachedCommandFile.Equals(PATH_NONE()) then
      Exit;
    CachedJoinFile := CachedCommandFile.GetParent().Append(JOIN_FILE_NAME);
  end;
  if CachedJoinFile.Equals(PATH_NONE()) then
    Exit;

  Stamp := PlayersFileStamp(CachedJoinFile);
  if (Stamp = 0) or (Stamp = LastJoinStamp) then
    Exit;
  LastJoinStamp := Stamp;

  try
    FS := TFileStream.Create(CachedJoinFile.ToNative, fmOpenRead or fmShareDenyNone);
    try
      SetLength(Buf, FS.Size);
      if FS.Size > 0 then
        FS.Read(PAnsiChar(Buf)^, FS.Size);
    finally
      FS.Free;
    end;
    Lines := TStringList.Create;
    try
      Lines.Text := UTF8Decode(Buf);
      UqJoinUrl := UTF8Encode(Trim(Lines.Values['url']));
      UqJoinCode := UTF8Encode(Trim(Lines.Values['code']));
      UqJoinGate := UTF8Encode(Trim(Lines.Values['gate'])) = '1';
    finally
      Lines.Free;
    end;
  except
    on E: Exception do
      Log.LogWarn('RemoteCommands join poll failed: ' + E.Message, 'URemote');
  end;
end;

procedure PollTonightPlaylist;
var
  Stamp: TDateTime;
  Src, Dst: TFileStream;
  OutFile: IPath;
begin
  // UltraQueue writes usdx-tonight.upl (the session setlist in .upl format)
  // into the songs root; mirror it into USDX's playlists dir so it shows up
  // under Select Song -> Playlists as "UltraQueue - Tonight".
  if CachedTonightFile = nil then
  begin
    if CachedCommandFile = nil then
      CachedCommandFile := CommandFilePath;
    if (CachedCommandFile = nil) or CachedCommandFile.Equals(PATH_NONE()) then
      Exit;
    CachedTonightFile := CachedCommandFile.GetParent().Append(TONIGHT_FILE_NAME);
  end;
  if CachedTonightFile.Equals(PATH_NONE()) then
    Exit;

  Stamp := PlayersFileStamp(CachedTonightFile);
  if (Stamp = 0) or (Stamp = LastTonightStamp) then
    Exit;

  try
    OutFile := PlaylistPath.Append('UltraQueue - Tonight.upl');
    Src := TFileStream.Create(CachedTonightFile.ToNative, fmOpenRead or fmShareDenyNone);
    try
      Dst := TFileStream.Create(OutFile.ToNative, fmCreate);
      try
        Dst.CopyFrom(Src, Src.Size);
      finally
        Dst.Free;
      end;
    finally
      Src.Free;
    end;
    LastTonightStamp := Stamp;
  except
    on E: Exception do
      Log.LogWarn('RemoteCommands tonight-playlist sync failed: ' + E.Message, 'URemote');
  end;
end;

function RemoteSongsDir: IPath;
begin
  if CachedCommandFile = nil then
    CachedCommandFile := CommandFilePath;
  if (CachedCommandFile <> nil) and (not CachedCommandFile.Equals(PATH_NONE())) then
    Result := CachedCommandFile.GetParent()
  else
    Result := PATH_NONE();
end;

{ Weighted beats already played on a track: whole lines behind the playhead
  plus the elapsed fraction of the line in progress. Multiplied by
  MaxSongPoints/Track.ScoreValue this is the score a perfect singer would
  hold right now — the denominator for live note-hit accuracy. }
function PlayedScoreValue(TrackIdx: integer): real;
var
  L, N, Beat: integer;
  Fr: PLineFragment;
begin
  Result := 0;
  if (CurrentSong = nil) or (TrackIdx < 0) or
     (TrackIdx > High(CurrentSong.Tracks)) then
    Exit;
  Beat := LyricsState.CurrentBeat;
  for L := 0 to CurrentSong.Tracks[TrackIdx].High do
    if CurrentSong.Tracks[TrackIdx].Lines[L].EndBeat < Beat then
      Result := Result + CurrentSong.Tracks[TrackIdx].Lines[L].ScoreValue
    else if CurrentSong.Tracks[TrackIdx].Lines[L].StartBeat <= Beat then
      for N := 0 to CurrentSong.Tracks[TrackIdx].Lines[L].HighNote do
      begin
        Fr := @CurrentSong.Tracks[TrackIdx].Lines[L].Notes[N];
        if Fr.StartBeat + Fr.Duration <= Beat then
          Result := Result + Fr.Duration * ScoreFactor[Fr.NoteType]
        else if Fr.StartBeat < Beat then
          Result := Result + (Beat - Fr.StartBeat) * ScoreFactor[Fr.NoteType];
      end;
end;

{ Live note-hit percentage for a singer: banked points (normal + golden
  share the same beat weighting) over what a perfect run would have earned
  on the beats already sung. Player i sings track i in duets; everyone
  shares track 0 otherwise. }
function LiveAccuracy(PlayerIdx: integer): integer;
var
  T: integer;
  Played, MaxPts: real;
begin
  Result := 0;
  if CurrentSong = nil then Exit;
  T := PlayerIdx;
  if (T < 0) or (T > High(CurrentSong.Tracks)) then T := 0;
  if CurrentSong.Tracks[T].ScoreValue <= 0 then Exit;
  Played := PlayedScoreValue(T);
  if Played <= 0 then Exit;
  MaxPts := (MAX_SONG_SCORE - MAX_SONG_LINE_BONUS) /
            CurrentSong.Tracks[T].ScoreValue * Played;
  Result := Round(100.0 * (Player[PlayerIdx].Score +
            Player[PlayerIdx].ScoreGolden) / MaxPts);
  if Result > 100 then Result := 100;
  if Result < 0 then Result := 0;
end;

procedure PollRemoteCommands;
var
  NowTicks: cardinal;
  FS: TFileStream;
  Buf, CurScreen: UTF8String;
  I, N, Ph, Ph2: integer;
  TScores, TLines, TGolds, TAccs, TColors, TMics: array of integer;
  TNames: array of UTF8String;
begin
  NowTicks := SDL_GetTicks;
  if (NowTicks - LastPollTicks) < POLL_INTERVAL_MS then
    Exit;
  LastPollTicks := NowTicks;

  if not Assigned(CachedCommandFile) then
    CachedCommandFile := CommandFilePath;
  if not Assigned(CachedCommandFile) or CachedCommandFile.Equals(PATH_NONE()) then
    Exit;

  // roster + join-info sync must run even when no command file exists
  PollPlayersFile;
  PollJoinFile;
  PollTonightPlaylist;

  // live playhead position + per-player running scores for UltraQueue
  // (sing screen only; up to 6 players feed the multi-way pitch duel)
  if Assigned(Display) and Assigned(Display.CurrentScreen) and
     (Display.CurrentScreen = @ScreenSing) then
  begin
    N := PlayersPlay;
    if Length(Player) < N then N := Length(Player);
    if N > 6 then N := 6;
    SetLength(TScores, N); SetLength(TLines, N);
    SetLength(TGolds, N); SetLength(TNames, N);
    SetLength(TAccs, N); SetLength(TColors, N); SetLength(TMics, N);
    for I := 0 to N - 1 do
    begin
      TScores[I] := Player[I].ScoreTotalInt;
      TLines[I] := Player[I].ScoreLineInt;
      TGolds[I] := Player[I].ScoreGoldenInt;
      TNames[I] := Player[I].Name;
      // patch 1.3: note-hit % live meter + USDX mic colour for the duel bar
      TAccs[I] := LiveAccuracy(I);
      TColors[I] := Ini.PlayerColor[I];
      // patch 1.5: live mic amplitude for "who's actually singing"
      if (I <= High(AudioInputProcessor.Sound)) and
         Assigned(AudioInputProcessor.Sound[I]) then
        TMics[I] := Round(AudioInputProcessor.Sound[I].MaxSampleVolume * 100);
    end;
    // phrase index per track feeds the live pitch-duel overlay (per-line gains)
    Ph := -1; Ph2 := -1;
    if Assigned(CurrentSong) and (Length(CurrentSong.Tracks) > 0) then
      Ph := CurrentSong.Tracks[0].CurrentLine;
    if Assigned(CurrentSong) and (Length(CurrentSong.Tracks) > 1) then
      Ph2 := CurrentSong.Tracks[1].CurrentLine;
    UNowPlaying.ReportNowPlayingPos(LyricsState.GetCurrentTime,
      TScores, TLines, TGolds, TNames, TAccs, TColors, TMics, Ph, Ph2,
      Assigned(ScreenSing) and ScreenSing.Paused);
    LastScreenName := 'sing';
  end
  else if Assigned(Display) and Assigned(Display.CurrentScreen) and
          (Display.CurrentScreen <> @ScreenScore) then
  begin
    // idle heartbeat naming the current screen (browser/name/main/...) — the
    // score screen is excluded so we never clobber the result file it wrote
    if Display.CurrentScreen = @ScreenSong then CurScreen := 'browser'
    else if Display.CurrentScreen = @ScreenName then CurScreen := 'name'
    else if Display.CurrentScreen = @ScreenMain then CurScreen := 'main'
    else if Display.CurrentScreen = @ScreenPartyOptions then CurScreen := 'party'
    else if Display.CurrentScreen = @ScreenPartyPlayer then CurScreen := 'partyplayers'
    else if Display.CurrentScreen = @ScreenPartyNewRound then CurScreen := 'partyround'
    else if Display.CurrentScreen = @ScreenPartyScore then CurScreen := 'partyscore'
    else if Display.CurrentScreen = @ScreenPartyWin then CurScreen := 'partywin'
    else if Display.CurrentScreen = @ScreenPartyRounds then CurScreen := 'partyrounds'
    else if Display.CurrentScreen = @ScreenPartyTournamentWin then CurScreen := 'partywin'
    else if Display.CurrentScreen = @ScreenPartyTournamentOptions then CurScreen := 'party'
    else if Display.CurrentScreen = @ScreenPartyTournamentPlayer then CurScreen := 'partyplayers'
    else if Display.CurrentScreen = @ScreenPartyTournamentRounds then CurScreen := 'partyrounds'
    else CurScreen := 'other';
    if CurScreen <> LastScreenName then
    begin
      LastScreenName := CurScreen;
      UNowPlaying.ReportNowPlayingScreen(CurScreen);
    end;
  end
  else
    LastScreenName := 'score';

  if not FileExists(CachedCommandFile.ToNative) then
    Exit;

  try
    FS := TFileStream.Create(CachedCommandFile.ToNative, fmOpenRead or fmShareDenyNone);
    try
      SetLength(Buf, FS.Size);
      if FS.Size > 0 then
        FS.Read(PAnsiChar(Buf)^, FS.Size);
    finally
      FS.Free;
    end;
    SysUtils.DeleteFile(CachedCommandFile.ToNative);
    if Length(Buf) > 0 then
      ExecuteCommand(Buf, CachedCommandFile);
  except
    on E: Exception do
      Log.LogWarn('RemoteCommands poll failed: ' + E.Message, 'URemote');
  end;
end;

finalization
  CachedCommandFile := nil;
  CachedPlayersFile := nil;
  CachedJoinFile := nil;

end.
