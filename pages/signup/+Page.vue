<template>
  <main class="relative flex min-h-screen items-center justify-center bg-muted/30 p-6">
    <div class="absolute right-4 top-4"><StorefrontPreferences /></div>
    <Alert v-if="!rootInitialized" class="w-full max-w-md">
      <AlertTitle>{{ messages.auth.signup.unavailable }}</AlertTitle>
      <AlertDescription>{{ messages.auth.signup.notInitialized }}</AlertDescription>
    </Alert>

    <Alert v-else-if="!registrationEnabled" class="w-full max-w-md">
      <AlertTitle>{{ messages.auth.signup.unavailable }}</AlertTitle>
      <AlertDescription>{{ messages.auth.signup.disabled }}</AlertDescription>
    </Alert>

    <Card v-else class="w-full max-w-md">
      <CardHeader>
        <CardTitle>{{ messages.auth.signup.title }}</CardTitle>
        <CardDescription>{{ messages.auth.signup.description }}</CardDescription>
      </CardHeader>
      <CardContent>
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
            {{ googleLoading ? (messages.auth.login?.signingInWithGoogle || "Connecting…") : (messages.auth.login?.continueWithGoogle || "Continue with Google") }}
          </Button>
          <div class="relative my-5">
            <div class="absolute inset-0 flex items-center" aria-hidden="true"><div class="w-full border-t" /></div>
            <div class="relative flex justify-center text-xs uppercase"><span class="bg-card px-2 text-muted-foreground">{{ messages.auth.login?.orEmail || "or email" }}</span></div>
          </div>
        </template>

        <form novalidate @submit.prevent="submit">
          <FieldGroup>
            <VeeField v-slot="{ componentField, errors }" name="name" :validate-on-input="true">
              <Field :data-invalid="errors.length > 0">
                <FieldLabel for="signup-name">{{ messages.auth.signup.name }}</FieldLabel>
                <Input id="signup-name" v-bind="componentField" autocomplete="name" :aria-invalid="errors.length > 0" />
                <FieldError v-if="errors.length" :errors="errors" />
              </Field>
            </VeeField>
            <VeeField v-slot="{ componentField, errors }" name="email" :validate-on-input="true">
              <Field :data-invalid="errors.length > 0">
                <FieldLabel for="signup-email">{{ messages.auth.signup.email }}</FieldLabel>
                <Input id="signup-email" v-bind="componentField" type="email" autocomplete="email" :aria-invalid="errors.length > 0" />
                <FieldError v-if="errors.length" :errors="errors" />
              </Field>
            </VeeField>
            <VeeField v-slot="{ componentField, errors }" name="password" :validate-on-input="true">
              <Field :data-invalid="errors.length > 0">
                <FieldLabel for="signup-password">{{ messages.auth.signup.password }}</FieldLabel>
                <Input id="signup-password" v-bind="componentField" type="password" autocomplete="new-password" :aria-invalid="errors.length > 0" />
                <FieldError v-if="errors.length" :errors="errors" />
              </Field>
            </VeeField>
            <VeeField v-slot="{ componentField, errors }" name="confirmPassword" :validate-on-input="true">
              <Field :data-invalid="errors.length > 0">
                <FieldLabel for="signup-confirm-password">{{ messages.auth.signup.confirmPassword }}</FieldLabel>
                <Input id="signup-confirm-password" v-bind="componentField" type="password" autocomplete="new-password" :aria-invalid="errors.length > 0" />
                <FieldError v-if="errors.length" :errors="errors" />
              </Field>
            </VeeField>
          </FieldGroup>
          <Button class="mt-6 w-full" type="submit" :disabled="isSubmitting || googleLoading">{{ isSubmitting ? messages.auth.signup.signingUp : messages.auth.signup.signUp }}</Button>
        </form>
      </CardContent>
      <CardFooter class="flex-col gap-3">
        <Button as="a" href="/login" class="w-full" variant="ghost">{{ messages.auth.signup.haveAccount }}</Button>
      </CardFooter>
    </Card>
  </main>
</template>

<script lang="ts" setup>
import { toTypedSchema } from "@vee-validate/zod";
import { Field as VeeField, useForm } from "vee-validate";
import { onMounted, ref } from "vue";

import { usePageContext } from "vike-vue/usePageContext";
import { toast } from "vue-sonner";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import StorefrontPreferences from "@/components/storefront/StorefrontPreferences.vue";
import { authClient } from "@/lib/auth-client";
import { useStorefrontPreferences } from "@/lib/storefront-preferences";

const pageContext = usePageContext() as ReturnType<typeof usePageContext> & {
  rootInitialized?: boolean;
  registrationEnabled?: boolean;
};
const { messages } = useStorefrontPreferences();
const rootInitialized = Boolean(pageContext.rootInitialized);
const registrationEnabled = pageContext.registrationEnabled === true;
const googleEnabled = ref(false);
const googleLoading = ref(false);

const schema = z.object({
  name: z.string().trim().min(1, messages.value.auth.signup.nameRequired).max(100, messages.value.auth.signup.nameTooLong),
  email: z.string().trim().email(messages.value.auth.signup.emailInvalid).max(320, messages.value.auth.signup.emailTooLong),
  password: z.string().min(8, messages.value.auth.signup.passwordTooShort).max(128, messages.value.auth.signup.passwordTooLong),
  confirmPassword: z.string(),
}).refine((values) => values.password === values.confirmPassword, { path: ["confirmPassword"], message: messages.value.auth.signup.passwordsMismatch });

const { handleSubmit, isSubmitting } = useForm({
  validationSchema: toTypedSchema(schema),
  initialValues: { name: "", email: "", password: "", confirmPassword: "" },
});

async function signInWithGoogle() {
  googleLoading.value = true;
  try {
    const result = await authClient.signIn.social({
      provider: "google",
      callbackURL: "/auth/continue",
    });
    if (result?.error) toast.error(messages.value.auth.signup.failed);
  } catch {
    toast.error(messages.value.auth.signup.requestFailed);
  } finally {
    googleLoading.value = false;
  }
}

const submit = handleSubmit(async ({ confirmPassword: _confirmPassword, ...input }) => {
  if (!rootInitialized || !registrationEnabled) return;
  try {
    const result = await authClient.signUp.email(input);
    if (result.error) {
      toast.error(messages.value.auth.signup.failed);
      return;
    }
    toast.success(messages.value.auth.signup.submitted);
  } catch {
    toast.error(messages.value.auth.signup.requestFailed);
  }
});

onMounted(() => {
  void fetch("/api/security/auth-providers")
    .then((r) => r.json() as Promise<{ google?: boolean }>)
    .then((j) => {
      if (j?.google) googleEnabled.value = true;
    })
    .catch(() => {});
});
</script>
