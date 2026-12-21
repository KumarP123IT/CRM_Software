/**
 * WhatsApp Embedded Signup — Meta's official popup flow.
 * Loads the Facebook JS SDK once, launches the signup dialog, and resolves
 * with the {code, phoneNumberId, businessAccountId} triple that
 * POST /channels/connect expects.
 *
 * Requires VITE_WHATSAPP_APP_ID and VITE_WHATSAPP_CONFIG_ID (the "Configuration
 * ID" from Meta App Dashboard → WhatsApp → Embedded Signup).
 */

export interface WhatsAppSignupResult {
  code: string;
  phoneNumberId: string;
  businessAccountId?: string;
}

declare global {
  interface Window {
    FB?: {
      init: (opts: Record<string, unknown>) => void;
      login: (
        cb: (res: { authResponse?: { code?: string } }) => void,
        opts: Record<string, unknown>,
      ) => void;
    };
    __waSdkLoaded?: Promise<void>;
  }
}

const APP_ID = import.meta.env["VITE_WHATSAPP_APP_ID"] as string | undefined;
const CONFIG_ID = import.meta.env["VITE_WHATSAPP_CONFIG_ID"] as string | undefined;

export function whatsappSignupConfigured(): boolean {
  return !!(APP_ID && CONFIG_ID);
}

function loadSdk(): Promise<void> {
  if (window.__waSdkLoaded) return window.__waSdkLoaded;
  window.__waSdkLoaded = new Promise((resolve, reject) => {
    if (window.FB) return resolve();
    const s = document.createElement("script");
    s.src = "https://connect.facebook.net/en_US/sdk.js";
    s.async = true;
    s.defer = true;
    s.onload = () => {
      window.FB?.init({
        appId: APP_ID,
        cookie: true,
        xfbml: true,
        version: "v21.0",
      });
      resolve();
    };
    s.onerror = () => reject(new Error("Failed to load Facebook SDK"));
    document.body.appendChild(s);
  });
  return window.__waSdkLoaded;
}

/**
 * Open the Embedded Signup popup. Resolves with credentials on FINISH,
 * rejects on cancel/error. Listens for the WA_EMBEDDED_SIGNUP postMessage
 * Meta fires when the flow completes.
 */
export async function launchWhatsAppSignup(): Promise<WhatsAppSignupResult> {
  if (!whatsappSignupConfigured() || !window.FB) {
    throw new Error("WhatsApp signup is not configured");
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("Signup timed out — please try again"));
    }, 5 * 60_000);

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== "https://www.facebook.com") return;
      const data = event.data as {
        type?: string;
        event?: string;
        data?: { code?: string; phone_number_id?: string; waba_id?: string };
      };
      if (data?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (data.event === "CANCEL") {
        clearTimeout(timeout);
        window.removeEventListener("message", onMessage);
        reject(new Error("Signup cancelled"));
        return;
      }
      if (data.event !== "FINISH") return;
      const d = data.data;
      if (!d?.code || !d.phone_number_id) {
        clearTimeout(timeout);
        window.removeEventListener("message", onMessage);
        reject(new Error("Signup finished but returned no credentials"));
        return;
      }
      clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      resolve({
        code: d.code,
        phoneNumberId: d.phone_number_id,
        ...(d.waba_id ? { businessAccountId: d.waba_id } : {}),
      });
    };
    window.addEventListener("message", onMessage);

    window.FB!.login(
      (response) => {
        // Fallback path — some flows return the code directly here.
        const code = response.authResponse?.code;
        if (!code) return; // message listener handles the FINISH event
      },
      {
        config_id: CONFIG_ID,
        response_type: "code",
        override_default_response_type: true,
        extras: {
          setup: {
            featureType: "whatsapp_business_app",
            sessionInfoVersion: "3",
          },
        },
      },
    );
  });
}

export async function startWhatsAppSignup(): Promise<WhatsAppSignupResult> {
  await loadSdk();
  return launchWhatsAppSignup();
}
