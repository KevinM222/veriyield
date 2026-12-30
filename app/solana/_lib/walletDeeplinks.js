// Documented wallet browse universal-link bases. Page URLs are encoded at
// runtime from the current location; these hosts are the wallets' published
// deeplink origins, not app hosts.
//
// Phantom browse:
//   https://docs.phantom.com/phantom-deeplinks/other-methods/browse
//   https://phantom.com/ul/browse/<url>?ref=<ref>
// Phantom host migration (phantom.app -> phantom.com):
//   https://docs.phantom.com/phantom-deeplinks/deeplinks-ios-and-android
// Solflare browse:
//   https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse
//   https://solflare.com/ul/v1/browse/<url>?ref=<ref>
// Backpack browse (in-app detection only; picker pins stay Phantom and Solflare):
//   https://docs.backpack.app/deeplinks/other-methods/browse
//   https://backpack.app/ul/v1/browse/<url>?ref=<ref>
//
// Desktop install pages are the existing download destinations for browsers
// that can use an extension.

export const PHANTOM_UL_ORIGIN = 'https://phantom.com';
export const PHANTOM_BROWSE_PATH = '/ul/browse/';
export const SOLFLARE_UL_ORIGIN = 'https://solflare.com';
export const SOLFLARE_BROWSE_PATH = '/ul/v1/browse/';
export const BACKPACK_UL_ORIGIN = 'https://backpack.app';
export const BACKPACK_BROWSE_PATH = '/ul/v1/browse/';

export const PHANTOM_INSTALL_URL = 'https://phantom.com/download';
export const SOLFLARE_INSTALL_URL = 'https://solflare.com/download';

export function walletBrowseUrl(origin, path, pageUrl, ref) {
  // The page URL and ref are encoded once. A raw URL in the path makes Phantom
  // open its home screen instead of the requesting page.
  return `${origin}${path}${encodeURIComponent(pageUrl)}?ref=${encodeURIComponent(ref)}`;
}

export function isPhantomBrowseUrl(href) {
  return typeof href === 'string'
    && href.startsWith(`${PHANTOM_UL_ORIGIN}${PHANTOM_BROWSE_PATH}`)
    && !href.includes('/download');
}

export function phantomBrowseUrl(pageUrl, ref) {
  return walletBrowseUrl(PHANTOM_UL_ORIGIN, PHANTOM_BROWSE_PATH, pageUrl, ref);
}

export function solflareBrowseUrl(pageUrl, ref) {
  return walletBrowseUrl(SOLFLARE_UL_ORIGIN, SOLFLARE_BROWSE_PATH, pageUrl, ref);
}

export function backpackBrowseUrl(pageUrl, ref) {
  return walletBrowseUrl(BACKPACK_UL_ORIGIN, BACKPACK_BROWSE_PATH, pageUrl, ref);
}
