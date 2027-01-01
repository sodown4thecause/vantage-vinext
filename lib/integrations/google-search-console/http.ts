import {
  GscApiError,
  GscConfigError,
  GscError,
  GscInvalidInputError,
  GscNotConnectedError,
  GscReauthRequiredError,
  GscSiteNotFoundError,
  GscSiteRequiredError,
  GscUnverifiedSiteError,
} from "./errors";

export type GscErrorBody = { error: string; message: string };

export function gscRouteError(error: unknown): {
  status: number;
  body: GscErrorBody;
} {
  if (error instanceof GscConfigError) {
    return {
      status: 503,
      body: {
        error: "gsc_not_configured",
        message: "Google Search Console is not configured on this deployment.",
      },
    };
  }
  if (error instanceof GscReauthRequiredError) {
    return {
      status: 409,
      body: {
        error: "reauth_required",
        message: "Google Search Console access expired. Reconnect Search Console.",
      },
    };
  }
  if (error instanceof GscNotConnectedError) {
    return {
      status: 409,
      body: {
        error: "not_connected",
        message: "Google Search Console is not connected for this workspace.",
      },
    };
  }
  if (
    error instanceof GscInvalidInputError ||
    error instanceof GscSiteRequiredError ||
    error instanceof GscSiteNotFoundError ||
    error instanceof GscUnverifiedSiteError
  ) {
    return { status: 400, body: { error: error.code, message: error.message } };
  }
  if (error instanceof GscApiError) {
    console.error("[gsc] google api error", {
      status: error.status,
      code: error.code,
    });
    return {
      status: 502,
      body: {
        error: "google_api_error",
        message: "Google Search Console returned an error. Try again.",
      },
    };
  }
  if (error instanceof GscError) {
    return { status: 400, body: { error: error.code, message: error.message } };
  }
  console.error(
    "[gsc] request failed",
    error instanceof Error ? error.name : "UnknownError",
  );
  return {
    status: 500,
    body: { error: "request_failed", message: "The request could not be completed." },
  };
}

/** Tools return structured failures so the model can read the next step. */
export function gscToolError(error: unknown): GscErrorBody {
  if (error instanceof GscInvalidInputError) {
    return { error: error.code, message: error.message };
  }
  if (error instanceof GscSiteRequiredError) {
    return {
      error: error.code,
      message:
        "Pass siteUrl or select a property in the Vantage SEO settings first.",
    };
  }
  if (
    error instanceof GscSiteNotFoundError ||
    error instanceof GscUnverifiedSiteError
  ) {
    return { error: error.code, message: error.message };
  }
  return gscRouteError(error).body;
}
