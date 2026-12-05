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

  C := 'state=playing'#10 +
       'artist=' + Song.Artist + #10 +
       'title=' + Song.Title + #10;
  WriteNowPlayingFile(CachedFile, C);
end;

procedure ReportNowPlayingIdle;
const
  C: UTF8String = 'state=idle'#10;
begin
  if Assigned(CachedFile) and not CachedFile.Equals(PATH_NONE()) then
    WriteNowPlayingFile(CachedFile, C);
end;

finalization
  ReportNowPlayingIdle;

end.
