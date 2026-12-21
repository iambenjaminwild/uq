/**
 * shapes — the cabinet's 2D profiles, shared by the body, face, window rim,
 * glass and interior. Units: cabinet 3.0 wide × 4.5 tall, floor at y=0,
 * front face at z≈0.45. Dome: semicircle r=1.5 centred (0,3.0).
 */
import * as THREE from 'three';

/** Full arched outline: rect base `y0`→3.0 + semicircle dome radius `r` at (0,3). */
export function archShape(y0: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(-r, y0);
  s.lineTo(-r, 3.0);
  s.absarc(0, 3.0, r, Math.PI, 0, true);
  s.lineTo(r, y0);
  s.closePath();
  return s;
}

export const WIN = { r: 0.95, cx: 0, cy: 3.24, y0: 2.98 } as const;

/** The dome window opening: rect y0→cy + arch radius r at (cx,cy). */
export function windowPath(scale = 1): THREE.Shape {
  const r = WIN.r * scale;
  const p = new THREE.Shape();
  p.moveTo(WIN.cx - r, WIN.y0);
  p.lineTo(WIN.cx - r, WIN.cy);
  p.absarc(WIN.cx, WIN.cy, r, Math.PI, 0, true);
  p.lineTo(WIN.cx + r, WIN.y0);
  p.closePath();
  return p;
}
