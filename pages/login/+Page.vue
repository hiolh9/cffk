<template>
  <main class="min-h-screen bg-muted/30 p-4 sm:p-6 lg:p-8">
    <div class="absolute right-4 top-4 z-10 sm:right-6 sm:top-6"><StorefrontPreferences /></div>
    <div class="mx-auto grid min-h-[calc(100dvh-2rem)] max-w-6xl overflow-hidden rounded-lg border bg-background shadow-sm lg:min-h-[calc(100dvh-4rem)] lg:grid-cols-[minmax(0,1.15fr)_26rem]">
      <section class="relative hidden overflow-hidden border-r bg-muted/30 p-10 lg:flex lg:flex-col">
        <a href="/" class="flex min-w-0 items-center gap-3 text-lg font-semibold" :aria-label="messages.auth.login.homeAriaLabel"><img :src="brandLogoUrl" :alt="`${siteName} Logo`" class="size-10 shrink-0 rounded-md object-contain" /><span class="truncate">{{ siteName }}</span></a>
        <div class="my-auto max-w-xl py-12">
          <p class="text-sm font-medium text-muted-foreground">{{ messages.auth.login.tagline }}</p>
          <h1 class="mt-4 whitespace-pre-line text-4xl font-semibold leading-tight tracking-normal">{{ messages.auth.login.headline }}</h1>
          <p class="mt-5 max-w-sm text-base leading-7 text-muted-foreground">{{ messages.auth.login.description }}</p>
          <div class="mt-10 grid grid-cols-[7.5rem_minmax(2rem,1fr)_7.5rem_minmax(2rem,1fr)_7.5rem] items-center">
            <div class="grid aspect-square min-w-0 place-items-center content-center gap-3 rounded-lg border bg-card p-3 text-center shadow-sm"><span class="grid size-10 place-items-center rounded-md bg-secondary"><ShoppingCartIcon class="size-5" /></span><span class="text-sm font-medium">{{ messages.auth.login.createOrder }}</span></div>
            <div class="relative h-full" aria-hidden="true"><div class="absolute inset-x-0 top-1/2 border-t border-dashed border-muted-foreground/40" /><ArrowRightIcon class="absolute left-1/2 top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 bg-muted/50 text-muted-foreground" /></div>
            <div class="grid aspect-square min-w-0 place-items-center content-center gap-3 rounded-lg border border-login-payment-border bg-login-payment p-3 text-center"><span class="grid size-10 place-items-center rounded-md bg-login-payment-icon text-login-payment-icon-foreground"><ShieldCheckIcon class="size-5" /></span><span class="text-sm font-medium text-login-payment-foreground">{{ messages.auth.login.securePayment }}</span></div>
            <div class="relative h-full" aria-hidden="true"><div class="absolute inset-x-0 top-1/2 border-t border-dashed border-muted-foreground/40" /><ArrowRightIcon class="absolute left-1/2 top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 bg-muted/50 text-muted-foreground" /></div>
            <div class="grid aspect-square min-w-0 place-items-center content-center gap-3 rounded-lg border border-login-delivery-border bg-login-delivery p-3 text-center"><span class="grid size-10 place-items-center rounded-md bg-login-delivery-icon text-login-delivery-icon-foreground"><PackageCheckIcon class="size-5" /></span><span class="text-sm font-medium text-login-delivery-foreground">{{ messages.auth.login.delivery }}</span></div>
          </div>
        </div>
        <p class="flex items-center gap-2 text-sm text-muted-foreground"><LockKeyholeIcon class="size-4" />{{ messages.auth.login.sslProtected }}</p>
      </section>

      <section class="flex min-w-0 items-center justify-center p-5 sm:p-8">
        <Card class="w-full max-w-md border bg-card shadow-sm">
          <CardHeader class="px-6 pt-6 sm:px-8 sm:pt-8">
            <a href="/" class="mb-8 flex min-w-0 items-center gap-3 lg:hidden" :aria-label="messages.auth.login.homeAriaLabel"><img :src="brandLogoUrl" :alt="`${siteName} Logo`" class="size-10 shrink-0 rounded-md object-contain" /><span class="truncate text-lg font-semibold">{{ siteName }}</span></a>
            <CardTitle class="text-center text-2xl tracking-normal">{{ messages.auth.login.welcomeBack }}</CardTitle>
          </CardHeader>
          <CardContent class="px-6 sm:px-8">
            <!-- Google OAuth (shown when server has GOOGLE_CLIENT_ID + SECRET) -->
            <template v-if="googleEnabled">
              <Button
                type="button"
                variant="outline"
                class="w-full gap-2"
                :disabled="googleLoading || isSubmitting"
                @click="signInWithGoogle"
              >
                <svg class="size-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                </svg>
                {{ googleLoading ? (messages.auth.login.signingInWithGoogle || "Connecting…") : (messages.auth.login.continueWithGoogle || "Continue with Google") }}
              </Button>
              <div class="relative my-5">
                <div class="absolute inset-0 flex items-center" aria-hidden="true"><div class="w-full border-t" /></div>
                <div class="relative flex justify-center text-xs uppercase"><span class="bg-card px-2 text-muted-foreground">{{ messages.auth.login.orEmail || "or email" }}</span></div>
              </div>
            </template>

            <form novalidate @submit.prevent="submit">
              <FieldGroup>
                <VeeField v-slot="{ componentField, errors }" name="email" :validate-on-input="true"><Field :data-invalid="errors.length > 0"><FieldLabel for="login-email">{{ messages.auth.login.email }}</FieldLabel><Input id="login-email" v-bind="componentField" type="email" autocomplete="email" :aria-invalid="errors.length > 0" /><FieldError v-if="errors.length" :errors="errors" /></Field></VeeField>
                <VeeField v-slot="{ componentField, errors }" name="password" :validate-on-input="true"><Field :data-invalid="errors.length > 0"><FieldLabel for="login-password">{{ messages.auth.login.password }}</FieldLabel><Input id="login-password" v-bind="componentField" type="password" autocomplete="current-password" :aria-invalid="errors.length > 0" /><FieldError v-if="errors.length" :errors="errors" /></Field></VeeField>
              </FieldGroup>
              <div v-if="turnstileSiteKey" ref="turnstileElement" class="mt-5 min-h-16" />
              <Alert v-if="formError" variant="destructive" class="mt-5"><AlertDescription>{{ formError }}</AlertDescription></Alert>
              <Button class="mt-6 w-full" type="submit" :disabled="isSubmitting || googleLoading">{{ isSubmitting ? messages.auth.login.signingIn : messages.auth.login.signIn }}</Button>
            </form>
          </CardContent>
          <CardFooter class="flex-col px-6 pb-6 sm:px-8 sm:pb-8">
            <div class="grid w-full justify-items-center gap-0">
              <Button as="a" href="/signup" variant="link">{{ messages.auth.login.createAccount }}</Button>
              <Button as="a" href="/forgot-password" variant="link">{{ messages.auth.login.forgotPassword }}</Button>
            </div>
          </CardFooter>
        </Card>
      </section>
    </div>
  </main>
</template>

<script lang="ts" setup>
import { toTypedSchema } from "@vee-validate/zod";
import { Field as VeeField, useForm } from "vee-validate";
import { navigate } from "vike/client/router";
import { usePageContext } from "vike-vue/usePageContext";
import { computed, nextTick, onMounted, ref } from "vue";

import { z } from "zod";
import { ArrowRightIcon, LockKeyholeIcon, PackageCheckIcon, ShieldCheckIcon, ShoppingCartIcon } from "@lucide/vue";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import StorefrontPreferences from "@/components/storefront/StorefrontPreferences.vue";
import { authClient } from "@/lib/auth-client";
import { classifyAuthError, type AuthErrorKind } from "@/lib/auth-error-messages";
import { useStorefrontPreferences } from "@/lib/storefront-preferences";
import logoUrl from "@/assets/logo.svg?url";

type Site = { name?: string | null; logo?: string | null };
const pageContext = usePageContext() as ReturnType<typeof usePageContext> & {
  site?: Site | null;
  googleAuthEnabled?: boolean;
};
const { messages } = useStorefrontPreferences();
const siteName = computed(() => pageContext.site?.name?.trim() || "CFFK-Shop");
const brandLogoUrl = computed(() => pageContext.site?.logo || logoUrl);

const turnstileElement = ref<HTMLElement | null>(null);
const turnstileSiteKey = ref<string | null>(null);
const turnstileToken = ref("");
const turnstileWidgetId = ref<string | null>(null);
const formError = ref<string | null>(null);
const googleLoading = ref(false);
const googleEnabled = ref(Boolean(pageContext.googleAuthEnabled));

const loginErrorMessages = computed<Record<AuthErrorKind, string>>(() => ({
  captcha: messages.value.auth.login.captchaFailed,
  rateLimited: messages.value.auth.login.tooManyRequests,
  origin: messages.value.auth.login.invalidOrigin,
  emailNotVerified: messages.value.auth.login.emailNotVerified,
  accountDisabled: messages.value.auth.login.accountDisabled,
  credentials: messages.value.auth.login.invalidCredentials,
  unknown: messages.value.auth.login.requestFailed,
}));

declare global {
  interface Window {
    turnstile?: {
      render: (
        element: HTMLElement,
        options: {
          sitekey: string;
          callback: (token: string) => void;
          "expired-callback": () => void;
          "error-callback"?: (errorCode?: string) => void;
        },
      ) => string;
      reset: (widgetId?: string) => void;
    };
  }
}

async function loadTurnstile() {
  const config = await fetch("/api/security/turnstile").then(
    (response) => response.json() as Promise<{ enabled: boolean; siteKey: string | null }>,
  );
  if (!config.enabled || !config.siteKey) return;
  turnstileSiteKey.value = config.siteKey;
  await nextTick();
  await new Promise<void>((resolve, reject) => {
    if (window.turnstile) {
      resolve();
      return;
    }
    const script = window.document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("TURNSTILE_LOAD_FAILED"));
    window.document.head.appendChild(script);
  });
  if (turnstileElement.value)
    turnstileWidgetId.value =
      window.turnstile?.render(turnstileElement.value, {
        sitekey: config.siteKey,
        callback: (token) => {
          turnstileToken.value = token;
        },
        "expired-callback": () => {
          turnstileToken.value = "";
        },
        "error-callback": (errorCode) => {
          turnstileToken.value = "";
          formError.value = errorCode
            ? `${messages.value.auth.login.captchaLoadFailed} (${errorCode})`
            : messages.value.auth.login.captchaLoadFailed;
        },
      }) ?? null;
}

function resetTurnstile() {
  turnstileToken.value = "";
  if (turnstileWidgetId.value) window.turnstile?.reset(turnstileWidgetId.value);
}

const { handleSubmit, isSubmitting } = useForm({
  validationSchema: toTypedSchema(
    z.object({
      email: z.string().trim().email(messages.value.auth.login.emailInvalid),
      password: z.string().min(1, messages.value.auth.login.passwordRequired),
    }),
  ),
  initialValues: { email: "", password: "" },
});

async function signInWithGoogle() {
  formError.value = null;
  googleLoading.value = true;
  try {
    const result = await authClient.signIn.social({
      provider: "google",
      callbackURL: "/auth/continue",
    });
    if (result?.error) {
      formError.value = loginErrorMessages.value[classifyAuthError(result.error)] || messages.value.auth.login.requestFailed;
    }
    // Redirect is handled by better-auth (full navigation to Google)
  } catch {
    formError.value = messages.value.auth.login.requestFailed;
  } finally {
    googleLoading.value = false;
  }
}

const submit = handleSubmit(async (input) => {
  try {
    formError.value = null;
    if (turnstileSiteKey.value && !turnstileToken.value) {
      formError.value = messages.value.auth.login.captchaRequired;
      return;
    }
    const result = await authClient.signIn.email({
      ...input,
      ...(turnstileToken.value ? { fetchOptions: { headers: { "x-captcha-response": turnstileToken.value } } } : {}),
    });
    if (result.error) {
      const errorKind = classifyAuthError(result.error);
      resetTurnstile();
      formError.value = loginErrorMessages.value[errorKind] || messages.value.auth.login.requestFailed;
      return;
    }
    if ((result.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) return;
    await navigate("/auth/continue");
  } catch {
    resetTurnstile();
    formError.value = messages.value.auth.login.requestFailed;
  }
});

onMounted(() => {
  void loadTurnstile().catch(() => {
    formError.value = messages.value.auth.login.captchaLoadFailed;
  });
  // Detect Google from public config if pageContext flag missing
  if (!googleEnabled.value) {
    void fetch("/api/security/auth-providers")
      .then((r) => r.json() as Promise<{ google?: boolean }>)
      .then((j) => {
        if (j?.google) googleEnabled.value = true;
      })
      .catch(() => {});
  }
});
</script>
