/**
 * macOS Keychain wrapper for cloud-provider API keys.
 *
 * Per the v2 plan, the user's API keys are part of the IP we protect — they
 * never leave the user's machine, never appear in IPC payloads back to the
 * renderer, and never get logged. The renderer can only ask "do we have a
 * key for this provider?" and "set/delete a key", not "give me the key
 * text". Keys are read into a short-lived process env at sidecar spawn time.
 */
import keytar from "keytar";

export type Provider = "gemini" | "fal" | "openai";

const SERVICE = "atelier";

const PROVIDER_NAMES: Record<Provider, string> = {
  gemini: "Google Gemini",
  fal: "fal.ai",
  openai: "OpenAI",
};

export const ALL_PROVIDERS: Provider[] = ["gemini", "fal", "openai"];

export function providerLabel(p: Provider): string {
  return PROVIDER_NAMES[p];
}

export async function setKey(provider: Provider, value: string): Promise<void> {
  const trimmed = value.trim();
  if (!trimmed) {
    await keytar.deletePassword(SERVICE, provider);
    return;
  }
  await keytar.setPassword(SERVICE, provider, trimmed);
}

export async function deleteKey(provider: Provider): Promise<void> {
  await keytar.deletePassword(SERVICE, provider);
}

export async function hasKey(provider: Provider): Promise<boolean> {
  const v = await keytar.getPassword(SERVICE, provider);
  return v != null && v.length > 0;
}

/** Returns the per-provider key presence, never the values. */
export async function statusAll(): Promise<Record<Provider, boolean>> {
  const out = {} as Record<Provider, boolean>;
  await Promise.all(
    ALL_PROVIDERS.map(async (p) => {
      out[p] = await hasKey(p);
    }),
  );
  return out;
}

/**
 * Pull the actual key text for sidecar spawn. ONLY call this in the main
 * process when starting the sidecar — never expose the result via IPC.
 * Returns env-var name → value pairs ready to merge into spawn options.
 */
export async function envForSidecar(): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  const [gemini, fal, openai] = await Promise.all([
    keytar.getPassword(SERVICE, "gemini"),
    keytar.getPassword(SERVICE, "fal"),
    keytar.getPassword(SERVICE, "openai"),
  ]);
  if (gemini) env.ATELIER_GEMINI_API_KEY = gemini;
  if (fal) env.ATELIER_FAL_API_KEY = fal;
  if (openai) env.ATELIER_OPENAI_API_KEY = openai;
  return env;
}
