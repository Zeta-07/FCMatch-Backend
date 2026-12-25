export type AdminBrowserContext = {
  readonly origin: string;
  readonly client: 'admin_web';
  readonly csrfFamily: string;
  readonly csrfNonce?: string;
};
