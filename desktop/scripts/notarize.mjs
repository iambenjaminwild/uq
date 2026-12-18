/**
 * electron-builder afterSign hook: notarize with notarytool when Apple
 * credentials are present; otherwise emit a clear warning and continue —
 * an unsigned/unnotarized build is still produced for testing.
 */
export default async function notarize(context) {
  const { electronPlatformName, appOutDir, packager } = context;
  if (electronPlatformName !== 'darwin') return;

  const { APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID } = process.env;
  if (!APPLE_ID || !APPLE_APP_SPECIFIC_PASSWORD || !APPLE_TEAM_ID) {
    console.warn(
      '[notarize] APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID not set —' +
      ' skipping notarization. Gatekeeper will quarantine this build;',
      'users must right-click → Open or remove the quarantine attribute.',
    );
    return;
  }
  const { notarize } = await import('@electron/notarize');
  const appName = packager.appInfo.productFilename;
  await notarize({
    appPath: `${appOutDir}/${appName}.app`,
    appleId: APPLE_ID,
    appleIdPassword: APPLE_APP_SPECIFIC_PASSWORD,
    teamId: APPLE_TEAM_ID,
    tool: 'notarytool',
  });
  console.log('[notarize] done');
}
