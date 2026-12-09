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
procedure ReportNowPlayingPos(const Seconds: double; const Scores, LineScores, GoldScores: array of integer;
  const Names: array of UTF8String; const Accuracies, MicColors: array of integer;
  const MicLevels: array of integer; const Phrase, Phrase2: integer; const Paused: boolean);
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
  USongs,
  UUQNoteLog;

const
  { Bridge protocol version — bump on any key/format change. Reported in
    every state file so UltraQueue can tell which patch build is running. }
  PATCH_VERSION = '1.5';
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
  UQNoteLogReset;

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
procedure ReportNowPlayingPos(const Seconds: double; const Scores, LineScores, GoldScores: array of integer;
  const Names: array of UTF8String; const Accuracies, MicColors: array of integer;
  const MicLevels: array of integer; const Phrase, Phrase2: integer; const Paused: boolean);
var
  C: UTF8String;
  FS: TFormatSettings;
  I, N: integer;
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
  // per-player live telemetry: p<n>score / p<n>line / p<n>gold / p<n>name
  // (up to 6 players — feeds UltraQueue's multi-way pitch duel)
  N := High(Scores);
  if High(LineScores) < N then N := High(LineScores);
  if High(GoldScores) < N then N := High(GoldScores);
  for I := 0 to N do
  begin
    if Scores[I] > 0 then
      C := C + 'p' + IntToStr(I + 1) + 'score=' + IntToStr(Scores[I]) + #10;
    if LineScores[I] > 0 then
      C := C + 'p' + IntToStr(I + 1) + 'line=' + IntToStr(LineScores[I]) + #10;
    if GoldScores[I] > 0 then
      C := C + 'p' + IntToStr(I + 1) + 'gold=' + IntToStr(GoldScores[I]) + #10;
    if (I <= High(Names)) and (Names[I] <> '') then
      C := C + 'p' + IntToStr(I + 1) + 'name=' + Names[I] + #10;
    if (I <= High(UqNoteHits)) and (UqNoteHits[I] <> '') then
      C := C + 'p' + IntToStr(I + 1) + 'notes=' + UqNoteHits[I] + #10;
    // patch 1.3: live note-hit % + mic colour for the duel overlay
    if (I <= High(Accuracies)) and (Accuracies[I] > 0) then
      C := C + 'p' + IntToStr(I + 1) + 'acc=' + IntToStr(Accuracies[I]) + #10;
    if (I <= High(MicColors)) and (MicColors[I] >= 1) then
      C := C + 'p' + IntToStr(I + 1) + 'color=' + IntToStr(MicColors[I]) + #10;
    // patch 1.5: live mic amplitude 0-100 — who's actually singing
    if (I <= High(MicLevels)) and (MicLevels[I] > 0) then
      C := C + 'p' + IntToStr(I + 1) + 'mic=' + IntToStr(MicLevels[I]) + #10;
  end;
  // legacy fields for older UltraQueue builds
  if (N >= 0) and (Scores[0] > 0) then
    C := C + 'score=' + IntToStr(Scores[0]) + #10;
  if (N >= 1) and (Scores[1] > 0) then
    C := C + 'score2=' + IntToStr(Scores[1]) + #10;
  // active lyric phrase index per track — feeds the live pitch duel/verdicts
  if Phrase >= 0 then
    C := C + 'line=' + IntToStr(Phrase) + #10;
  if Phrase2 >= 0 then
    C := C + 'line2=' + IntToStr(Phrase2) + #10;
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
