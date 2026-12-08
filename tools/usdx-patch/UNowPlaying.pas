{*
 * Now-playing reporter for external integrations (e.g. UltraQueue).
 *
 * Writes a tiny key=value state file into the song directory root whenever a
 * song starts playing, and marks it idle when the sing screen is left or the
 * score/main screen appears. The file uses a .json extension on purpose:
 * USDX only scans *.txt for songs, so it is invisible to the library scanner.
 *}
unit UNowPlaying;

interface
{$IFDEF FPC}
  {$MODE Delphi}
{$ENDIF}

uses
  USong;

procedure ReportNowPlaying(const Song: TSong);
procedure ReportNowPlayingPos(const Seconds: double; const Score1, Score2, P1Line, P1Gold, P2Line, P2Gold, Phrase: integer; const Paused: boolean);
procedure ReportNowPlayingResult(const PlayerLines: UTF8String);
procedure ReportNowPlayingScreen(const Screen: UTF8String);
procedure ReportNowPlayingIdle;

implementation

uses
  Classes,
  SysUtils,
  ULog,
  UPath,
  UPathUtils,
  USongs;

const
  { Bridge protocol version — bump on any key/format change. Reported in
    every state file so UltraQueue can tell which patch build is running. }
  PATCH_VERSION = '1.1';
  STATE_FILE_NAME = 'usdx-nowplaying.json';

var
  CachedFile: IPath = nil;
  LastArtist: UTF8String = '';
  LastTitle: UTF8String = '';
  Playing: boolean = false;
  LastReportedPos: double = -1;
  LastPaused: boolean = false;

function NowPlayingPathFor(const SongDir: IPath): IPath;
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
    // deepest song root containing the song's folder wins
    if Abs.IsChildOf(P, false) and (Length(P.ToNative) > BestLen) then
    begin
      BestLen := Length(P.ToNative);
      Result := P;
    end;
  end;

  if not Result.Equals(PATH_NONE()) then
    Result := Result.Append(STATE_FILE_NAME);
end;

procedure WriteNowPlayingFile(const FilePath: IPath; const Content: UTF8String);
var
  FS: TFileStream;
begin
  if (FilePath = nil) or FilePath.Equals(PATH_NONE()) then
    Exit;
  try
    FS := TFileStream.Create(FilePath.ToNative, fmCreate);
    try
      if Length(Content) > 0 then
        FS.Write(PAnsiChar(Content)^, Length(Content));
    finally
      FS.Free;
    end;
  except
    on E: Exception do
      Log.LogWarn('NowPlaying write failed: ' + E.Message, 'UNowPlaying');
  end;
end;

procedure ReportNowPlaying(const Song: TSong);
var
  C: UTF8String;
begin
  if (not Assigned(Song)) or Song.Path.Equals(PATH_NONE()) then
    Exit;

  if not Assigned(CachedFile) then
    CachedFile := NowPlayingPathFor(Song.Path);
  if not Assigned(CachedFile) or CachedFile.Equals(PATH_NONE()) then
    Exit;

  LastArtist := Song.Artist;
  LastTitle := Song.Title;
  Playing := true;
  LastReportedPos := 0;
  LastPaused := false;

  C := 'state=playing'#10 +
       'patchver=' + PATCH_VERSION + #10 +
       'artist=' + LastArtist + #10 +
       'title=' + LastTitle + #10 +
       'pos=0'#10;
  WriteNowPlayingFile(CachedFile, C);
end;

{ Rewrites the state file with the current playhead position (seconds), the
  running score of players 1/2 (0 = none / fewer than 2 singing) and the pause
  flag. Called from the remote-commands poll while the sing screen is up;
  artist/title are replayed from the last ReportNowPlaying call so the file
  stays complete. }
procedure ReportNowPlayingPos(const Seconds: double; const Score1, Score2, P1Line, P1Gold, P2Line, P2Gold, Phrase: integer; const Paused: boolean);
var
  C: UTF8String;
  FS: TFormatSettings;
begin
  if (not Playing) or (not Assigned(CachedFile)) or CachedFile.Equals(PATH_NONE()) then
    Exit;
  // the caller polls at 2 Hz; once a second is plenty for lyric sync
  if (Seconds >= LastReportedPos) and (Seconds - LastReportedPos < 0.9) and (Paused = LastPaused) then
    Exit;
  LastReportedPos := Seconds;
  LastPaused := Paused;

  FS := DefaultFormatSettings;
  FS.DecimalSeparator := '.';
  C := 'state=playing'#10 +
       'patchver=' + PATCH_VERSION + #10 +
       'artist=' + LastArtist + #10 +
       'title=' + LastTitle + #10 +
       'pos=' + FloatToStrF(Seconds, ffFixed, 15, 1, FS) + #10;
  if Paused then
    C := C + 'paused=1'#10;
  if Score1 > 0 then
    C := C + 'score=' + IntToStr(Score1) + #10;
  if Score2 > 0 then
    C := C + 'score2=' + IntToStr(Score2) + #10;
  // per-phrase telemetry for the live pitch duel: which lyric line is
  // active plus each singer's line/golden subtotals so far
  if Phrase >= 0 then
    C := C + 'line=' + IntToStr(Phrase) + #10;
  if P1Line > 0 then
    C := C + 'p1line=' + IntToStr(P1Line) + #10;
  if P1Gold > 0 then
    C := C + 'p1gold=' + IntToStr(P1Gold) + #10;
  if P2Line > 0 then
    C := C + 'p2line=' + IntToStr(P2Line) + #10;
  if P2Gold > 0 then
    C := C + 'p2gold=' + IntToStr(P2Gold) + #10;
  WriteNowPlayingFile(CachedFile, C);
end;

{ Writes the final results when the score screen appears. PlayerLines is a
  prebuilt block of "p<n>name=/score=/golden=/line=/rating=" lines built by the
  caller (which can reach the Player records). }
procedure ReportNowPlayingResult(const PlayerLines: UTF8String);
var
  C: UTF8String;
begin
  Playing := false;
  if (not Assigned(CachedFile)) or CachedFile.Equals(PATH_NONE()) then
    Exit;
  C := 'state=result'#10 +
       'patchver=' + PATCH_VERSION + #10 +
       'screen=score'#10 +
       'artist=' + LastArtist + #10 +
       'title=' + LastTitle + #10 +
       PlayerLines;
  WriteNowPlayingFile(CachedFile, C);
end;

{ Idle-state heartbeat naming the screen USDX is currently on, so the server
  can tell "sitting in the song browser" from "name select" etc. Never called
  while a song plays or while the score screen holds the result file. }
procedure ReportNowPlayingScreen(const Screen: UTF8String);
var
  C: UTF8String;
begin
  if (not Assigned(CachedFile)) or CachedFile.Equals(PATH_NONE()) then
  begin
    // no song has played yet — derive the state path from the first song root
    if (CatSongs = nil) or (Length(CatSongs.Song) = 0) then Exit;
    CachedFile := NowPlayingPathFor(CatSongs.Song[0].Path);
    if (not Assigned(CachedFile)) or CachedFile.Equals(PATH_NONE()) then Exit;
  end;
  C := 'state=idle'#10 +
       'patchver=' + PATCH_VERSION + #10 +
       'screen=' + Screen + #10;
  WriteNowPlayingFile(CachedFile, C);
end;

procedure ReportNowPlayingIdle;
begin
  Playing := false;
  if Assigned(CachedFile) and not CachedFile.Equals(PATH_NONE()) then
    WriteNowPlayingFile(CachedFile, 'state=idle'#10 + 'patchver=' + PATCH_VERSION + #10);
end;

finalization
  ReportNowPlayingIdle;

end.
