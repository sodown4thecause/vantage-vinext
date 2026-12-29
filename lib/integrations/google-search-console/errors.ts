export class GscConfigError extends Error {
  readonly code = "gsc_not_configured";
  constructor(message: string) {
    super(message);
    this.name = "GscConfigError";
  }
}

export class GscError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "GscError";
    this.code = code;
  }
}

export class GscNotConnectedError extends GscError {
  constructor() {
    super("not_connected", "Google Search Console is not connected for this workspace.");
    this.name = "GscNotConnectedError";
  }
}

export class GscReauthRequiredError extends GscError {
  constructor(message = "Google Search Console access expired. Reconnect Search Console.") {
    super("reauth_required", message);
    this.name = "GscReauthRequiredError";
  }
}

export class GscInvalidInputError extends GscError {
  constructor(message: string) {
    super("invalid_request", message);
    this.name = "GscInvalidInputError";
  }
}

export class GscSiteRequiredError extends GscError {
  constructor() {
    super("site_required", "siteUrl is required when no property is selected.");
    this.name = "GscSiteRequiredError";
  }
}

export class GscSiteNotFoundError extends GscError {
  constructor(siteUrl: string) {
    super("site_not_found", `The property ${siteUrl} is not available to this Google account.`);
    this.name = "GscSiteNotFoundError";
  }
}

export class GscUnverifiedSiteError extends GscError {
  constructor(siteUrl: string) {
    super("site_unverified", `The property ${siteUrl} is not verified for this Google account.`);
    this.name = "GscUnverifiedSiteError";
  }
}

export class GscApiError extends GscError {
  readonly status: number;
  constructor(message: string, status: number, code = "google_api_error") {
    super(code, message);
    this.name = "GscApiError";
    this.status = status;
  }
}
