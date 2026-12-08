unit UUQNoteLog;

{ UltraQueue bridge: per-note hit log. UNote appends '1'/'0' for every sung
  note fragment; UNowPlaying emits it as p<n>notes= so UltraQueue can draw
  the live pitch waterfall on the jumbotron. Leaf unit — no dependencies so
  UNote can use it without circularity. }

interface

uses
  SysUtils;

var
  UqNoteHits: array[0..5] of UTF8String;

procedure UQNoteLogHit(PlayerIndex: integer; Hit: boolean);
procedure UQNoteLogReset;

implementation

procedure UQNoteLogHit(PlayerIndex: integer; Hit: boolean);
begin
  if (PlayerIndex < 0) or (PlayerIndex > High(UqNoteHits)) then Exit;
  if Length(UqNoteHits[PlayerIndex]) >= 4000 then Exit; // cap ~80min of notes
  if Hit then
    UqNoteHits[PlayerIndex] := UqNoteHits[PlayerIndex] + '1'
  else
    UqNoteHits[PlayerIndex] := UqNoteHits[PlayerIndex] + '0';
end;

procedure UQNoteLogReset;
var
  I: integer;
begin
  for I := 0 to High(UqNoteHits) do UqNoteHits[I] := '';
end;

end.
