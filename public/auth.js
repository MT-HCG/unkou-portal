// Microsoftアカウント(Entra ID)でのサインイン。MSAL Browser(vendor/)を使う。
const scopes = ['User.Read', 'Files.ReadWrite'];

export function createAuth(config) {
  if (!config.clientId || !globalThis.msal) return null;
  const redirectUri = location.origin + location.pathname;
  const app = new globalThis.msal.PublicClientApplication({
    auth: {
      clientId: config.clientId,
      authority: 'https://login.microsoftonline.com/' + (config.tenant || 'organizations'),
      redirectUri,
      postLogoutRedirectUri: redirectUri,
      navigateToLoginRequestUrl: false
    },
    cache: { cacheLocation: 'localStorage' }
  });
  const auth = {
    account: null,
    async init() {
      await app.initialize();
      const result = await app.handleRedirectPromise();
      auth.account = result?.account ?? app.getActiveAccount() ?? app.getAllAccounts()[0] ?? null;
      if (auth.account) app.setActiveAccount(auth.account);
    },
    signIn: () => app.loginRedirect({ scopes }),
    signOut: () => app.logoutRedirect({ account: auth.account }),
    async getToken() {
      try {
        return (await app.acquireTokenSilent({ scopes, account: auth.account })).accessToken;
      } catch {
        throw Object.assign(new Error('サインインが必要です'), { code: 'auth' });
      }
    }
  };
  return auth;
}
