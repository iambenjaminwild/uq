/** Shared helper for the shot scripts: the jukebox is a hidden easter egg —
 *  five clicks on the U in the UQ STAGE title opens it. */
export async function openJukebox(page) {
  const u = page.locator('.stage-menu-u');
  for (let i = 0; i < 5; i++) await u.click();
}
