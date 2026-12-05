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
  SDL2,
  SysUtils,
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

procedure ExecuteCommand(const Content: UTF8String);
var
  Lines: TStringList;
  Action, Artist, Title, TsStr, P1Name, P2Name: UTF8String;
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
    end;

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
      ExecuteCommand(Buf);
  except
    on E: Exception do
      Log.LogWarn('RemoteCommands poll failed: ' + E.Message, 'URemote');
  end;
end;

finalization
  CachedCommandFile := nil;

end.
