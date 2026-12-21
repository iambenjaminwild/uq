/**
 * materials — shared PBR material definitions for the procedural cabinet.
 * Kept as plain objects so every consumer renders the same lacquer/chrome.
 */
export const MAT = {
  lacquer: { color: '#a3161c', roughness: 0.32, metalness: 0.04, clearcoat: 1, clearcoatRoughness: 0.12 },
  lacquerDark: { color: '#7c1014', roughness: 0.4, metalness: 0.04, clearcoat: 0.8, clearcoatRoughness: 0.2 },
  cream: { color: '#efe3c8', roughness: 0.62, metalness: 0.02 },
  chrome: { color: '#eef1f4', roughness: 0.15, metalness: 1 },
  chromeDark: { color: '#b8bec6', roughness: 0.25, metalness: 1 },
  brass: { color: '#c8a24a', roughness: 0.28, metalness: 1 },
  vinyl: { color: '#0d0d10', roughness: 0.4, metalness: 0.28 },
  vinylEdge: { color: '#c9ced4', roughness: 0.22, metalness: 1 },
  paper: { color: '#f4ead0', roughness: 0.7, metalness: 0 },
  amber: { color: '#e8a94f', roughness: 0.85, metalness: 0 },
} as const;
