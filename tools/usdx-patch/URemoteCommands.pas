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

procedure PollRemoteCommands;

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
  UNote,
  UPath,
  UPathUtils,
  USongs;

const
  COMMAND_FILE_NAME = 'usdx-command.ucmd';
  POLL_INTERVAL_MS = 500;

var
  CachedCommandFile: IPath = nil;
  LastPollTicks: cardinal = 0;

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

{ Installs an avatar image dropped next to the command file into USDX's avatar
  directory, registers its MD5 so the name screen's avatar picker resolves it,
  and points player 1's avatar slot at it. avatar= (empty) clears the slot. }
procedure ApplyAvatar(const CommandFile: IPath; const AvatarParam: UTF8String; HasKey: boolean);
var
  I, Len: integer;
  Name, Ext: UTF8String;
  Src, Dest: IPath;
  Hash: string;
  Copied: boolean;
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
  if Src.Equals(PATH_NONE()) or (not FileExists(Src.ToNative)) then
  begin
    Log.LogWarn('RemoteCommands: avatar file not found: ' + Name, 'URemote');
    Exit;
  end;

  Ext := LowerCase(ExtractFileExt(Name));
  Copied := false;
  Dest := PATH_NONE();
  for I := 0 to AvatarsPaths.Count - 1 do
  begin
    Dest := (AvatarsPaths[I] as IPath).Append(UTF8Decode('ultraqueue-avatar' + Ext));
    try
      if Src.CopyFile(Dest, false) then
      begin
        Copied := true;
        Break;
      end;
    except
      on E: Exception do
        Log.LogWarn('RemoteCommands: avatar copy failed: ' + E.Message, 'URemote');
    end;
  end;
  if (not Copied) or Dest.Equals(PATH_NONE()) or (not FileExists(Dest.ToNative)) then
  begin
    Log.LogWarn('RemoteCommands: could not install avatar ' + Name, 'URemote');
    Exit;
  end;

  Hash := UpperCase(MD5Print(MD5File(Dest.ToNative)));
  if not AvatarHashExists(Hash) then
  begin
    Len := Length(AvatarsList);
    SetLength(AvatarsList, Len + 1);
    SetLength(AvatarsMD5, Len + 1);
    AvatarsList[Len] := Dest;
    AvatarsMD5[Len] := Hash;
  end;

  Ini.PlayerAvatar[0] := Hash;
  Ini.SavePlayerAvatars;
  AvatarPlayerTextures[1] := Avatars.AddAvatar(Dest).GetTexture;
  Log.LogInfo('RemoteCommands: avatar set for player 1 (' + Name + ')', 'URemote');
end;

procedure ExecuteCommand(const Content: UTF8String; const CommandFile: IPath);
var
  Lines: TStringList;
  Action, Artist, Title, TsStr, P1Name, P2Name, AvatarParam: UTF8String;
  HasAvatar: boolean;
  SongIndex, I: integer;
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
  end;
end;

procedure PollRemoteCommands;
var
  NowTicks: cardinal;
  FS: TFileStream;
  Buf: UTF8String;
begin
  NowTicks := SDL_GetTicks;
  if (NowTicks - LastPollTicks) < POLL_INTERVAL_MS then
    Exit;
  LastPollTicks := NowTicks;

  if not Assigned(CachedCommandFile) then
    CachedCommandFile := CommandFilePath;
  if not Assigned(CachedCommandFile) or CachedCommandFile.Equals(PATH_NONE()) then
    Exit;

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

end.
