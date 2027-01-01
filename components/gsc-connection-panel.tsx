"use client";

import { useEffect, useState } from "react";

type GscProperty = {
  siteUrl: string;
  permissionLevel: string;
};

const ERROR_MESSAGES: Record<string, string> = {
  access_denied: "Google sign-in was cancelled.",
  invalid_state: "That sign-in link expired. Try connecting again.",
  invalid_grant: "Google rejected the sign-in. Try connecting again.",
  missing_code: "Google did not return an authorization code. Try again.",
  missing_refresh_token:
    "Google did not return offline access. Remove Vantage from your Google permissions and connect again.",
  scope_not_granted:
    "The Search Console read-only permission was not granted. Connect again and approve it.",
  not_configured:
    "Google Search Console is not configured on this deployment yet.",
  forbidden: "That Google account could not be linked to this workspace.",
};

function errorMessage(code: string | null): string | null {
  if (!code) return null;
  return ERROR_MESSAGES[code] ?? "Could not connect Google Search Console. Try again.";
}

export function GscConnectionPanel(props: {
  workspaceId: string;
  connected: boolean;
  selectedSiteUrl: string | null;
  connectedAt: string | null;
  justConnected: boolean;
  errorCode: string | null;
}) {
  const [connected, setConnected] = useState(props.connected);
  const [properties, setProperties] = useState<GscProperty[]>([]);
  const [selected, setSelected] = useState(props.selectedSiteUrl ?? "");
  const [savedSite, setSavedSite] = useState(props.selectedSiteUrl ?? "");
  const [loading, setLoading] = useState(props.connected);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const connectHref = `/api/integrations/google-search-console/connect?workspaceId=${encodeURIComponent(
    props.workspaceId,
  )}`;
  const connectError = errorMessage(props.errorCode);

  useEffect(() => {
    if (!connected || needsReauth) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    fetch(
      `/api/integrations/google-search-console/sites?workspaceId=${encodeURIComponent(
        props.workspaceId,
      )}`,
      { headers: { accept: "application/json" }, cache: "no-store" },
    )
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as
          | {
              connected?: boolean;
              selectedSiteUrl?: string | null;
              properties?: GscProperty[];
              error?: string;
            }
          | null;
        if (cancelled) return;
        if (!response.ok) {
          if (body?.error === "reauth_required") {
            setNeedsReauth(true);
            return;
          }
          if (body?.error === "not_connected") {
            setConnected(false);
            return;
          }
          setLoadError("Could not load Search Console properties. Try again.");
          return;
        }
        if (body?.connected === false) {
          setConnected(false);
          return;
        }
        // Google lists unverified sites too, but they cannot be chosen.
        setProperties(Array.isArray(body?.properties)
          ? body.properties.filter((property) => property.permissionLevel !== "siteUnverifiedUser") : []);
        if (typeof body?.selectedSiteUrl === "string" && body.selectedSiteUrl) {
          setSelected(body.selectedSiteUrl);
          setSavedSite(body.selectedSiteUrl);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError("Could not load Search Console properties. Try again.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [connected, needsReauth, props.workspaceId, reloadKey]);

  async function saveSite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setSaving(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      const response = await fetch(
        "/api/integrations/google-search-console/sites",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            workspaceId: props.workspaceId,
            siteUrl: selected,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { selectedSiteUrl?: string; error?: string; message?: string }
        | null;
      if (!response.ok) {
        if (body?.error === "reauth_required") {
          setNeedsReauth(true);
          return;
        }
        if (body?.error === "not_connected") {
          setConnected(false);
          return;
        }
        setSaveError(
          body?.error === "site_not_found" || body?.error === "site_unverified"
            ? "That property is no longer available to this Google account. Pick another one."
            : "Could not save the selected property. Try again.",
        );
        return;
      }
      const next = body?.selectedSiteUrl ?? selected;
      setSelected(next);
      setSavedSite(next);
      setSaveMessage(`Selected property saved: ${next}`);
    } catch {
      setSaveError("Could not save the selected property. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 text-sm text-slate-700">
      {props.justConnected && !connectError ? (
        <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-emerald-800">
          Google Search Console connected. Choose the property to use.
        </p>
      ) : null}
      {connectError ? (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
          {connectError}
        </p>
      ) : null}

      {!connected ? (
        <>
          <p>
            Connect a Google account with verified Search Console properties.
            Vantage requests read-only access
            (<code className="text-xs">webmasters.readonly</code>) and stores an
            encrypted refresh token for this workspace.
          </p>
          <div>
            <a
              href={connectHref}
              className="inline-flex rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
            >
              Connect Google Search Console
            </a>
          </div>
        </>
      ) : (
        <>
          <p>
            Connected{props.connectedAt ? ` on ${props.connectedAt.slice(0, 10)}` : ""}.{" "}
            <a href={connectHref} className="text-slate-900 underline">
              Reconnect
            </a>{" "}
            to use a different Google account.
          </p>

          {needsReauth ? (
            <div className="flex flex-col gap-3">
              <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
                Google Search Console access expired. Reconnect to load your
                properties again.
              </p>
              <div>
                <a
                  href={connectHref}
                  className="inline-flex rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  Reconnect Google Search Console
                </a>
              </div>
            </div>
          ) : null}

          {!needsReauth && loading ? (
            <p role="status" className="text-slate-600">
              Loading Search Console properties...
            </p>
          ) : null}

          {!needsReauth && !loading && loadError ? (
            <div className="flex flex-col gap-2">
              <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
                {loadError}
              </p>
              <div>
                <button
                  type="button"
                  onClick={() => setReloadKey((value) => value + 1)}
                  className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-900 hover:bg-slate-50"
                >
                  Try again
                </button>
              </div>
            </div>
          ) : null}

          {!needsReauth && !loading && !loadError && properties.length === 0 ? (
            <p>The connected Google account has no Search Console properties.</p>
          ) : null}

          {!needsReauth && !loading && !loadError && properties.length > 0 ? (
            <form onSubmit={saveSite} className="flex flex-col gap-4">
              <fieldset className="flex flex-col gap-2">
                <legend className="font-medium text-slate-900">
                  Choose a Search Console property
                </legend>
                {properties.map((property) => (
                  <label
                    key={property.siteUrl}
                    className="flex cursor-pointer items-start gap-2 rounded-md border border-slate-200 px-3 py-2 hover:bg-slate-50"
                  >
                    <input
                      type="radio"
                      name="gsc-site"
                      value={property.siteUrl}
                      checked={selected === property.siteUrl}
                      onChange={(event) => setSelected(event.target.value)}
                      className="mt-1"
                    />
                    <span className="min-w-0 break-all">
                      <span className="block font-medium text-slate-900">
                        {property.siteUrl}
                      </span>
                      <span className="block text-xs text-slate-500">
                        {property.permissionLevel}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={saving || !selected || selected === savedSite}
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {saving ? "Saving..." : "Save selected property"}
                </button>
                {savedSite ? (
                  <span className="text-xs text-slate-500">
                    Current: {savedSite}
                  </span>
                ) : null}
              </div>
              {saveMessage ? (
                <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-emerald-800">
                  {saveMessage}
                </p>
              ) : null}
              {saveError ? (
                <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
                  {saveError}
                </p>
              ) : null}
            </form>
          ) : null}
        </>
      )}
    </div>
  );
}
