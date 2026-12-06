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
procedure ReportNowPlayingPos(const Seconds: double; const Score1, Score2: integer);
procedure ReportNowPlayingIdle;

implementation

uses
  Classes,
  SysUtils,
  ULog,
  UPath,
  UPathUtils;

const
  STATE_FILE_NAME = 'usdx-nowplaying.json';

var
  CachedFile: IPath = nil;
  LastArtist: UTF8String = '';
  LastTitle: UTF8String = '';
  Playing: boolean = false;
  LastReportedPos: double = -1;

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

  C := 'state=playing'#10 +
       'artist=' + LastArtist + #10 +
       'title=' + LastTitle + #10 +
       'pos=0'#10;
  WriteNowPlayingFile(CachedFile, C);
end;

{ Rewrites the state file with the current playhead position (seconds) and the
  running score of players 1/2 (0 = none / fewer than 2 singing). Called from
  the remote-commands poll while the sing screen is up; artist/title are
  replayed from the last ReportNowPlaying call so the file stays complete. }
procedure ReportNowPlayingPos(const Seconds: double; const Score1, Score2: integer);
var
  C: UTF8String;
  FS: TFormatSettings;
begin
  if (not Playing) or (not Assigned(CachedFile)) or CachedFile.Equals(PATH_NONE()) then
    Exit;
  // the caller polls at 2 Hz; once a second is plenty for lyric sync
  if (Seconds >= LastReportedPos) and (Seconds - LastReportedPos < 0.9) then
    Exit;
  LastReportedPos := Seconds;

  FS := DefaultFormatSettings;
  FS.DecimalSeparator := '.';
  C := 'state=playing'#10 +
       'artist=' + LastArtist + #10 +
       'title=' + LastTitle + #10 +
       'pos=' + FloatToStrF(Seconds, ffFixed, 15, 1, FS) + #10;
  if Score1 > 0 then
    C := C + 'score=' + IntToStr(Score1) + #10;
  if Score2 > 0 then
    C := C + 'score2=' + IntToStr(Score2) + #10;
  WriteNowPlayingFile(CachedFile, C);
end;

procedure ReportNowPlayingIdle;
const
  C: UTF8String = 'state=idle'#10;
begin
  Playing := false;
  if Assigned(CachedFile) and not CachedFile.Equals(PATH_NONE()) then
    WriteNowPlayingFile(CachedFile, C);
end;

finalization
  ReportNowPlayingIdle;

end.
