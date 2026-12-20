<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { oidcErrorMessage } from '@/utils/oidcErrors';

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();
const password = ref('');
const busy = ref(false);

const oidcError = computed(() => oidcErrorMessage(route.query.oidc_error));
// Bei OIDC_ONLY bleibt das Passwort-Formular über /login?local=1 erreichbar (Notzugang).
const showPassword = computed(() => !auth.oidc.only || route.query.local === '1');

async function submit() {
  if (!password.value) return;
  busy.value = true;
  const ok = await auth.login(password.value);
  busy.value = false;
  if (ok) router.push({ name: 'editor' });
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center px-6">
    <div class="w-full max-w-sm card">
      <h1 class="mb-6 text-center font-display text-3xl tracking-wide">Activity Share</h1>

      <div v-if="auth.oidc.enabled" class="space-y-3">
        <a href="/auth/oidc/login" class="btn-primary flex w-full items-center justify-center gap-2" data-test="oidc-login">
          <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
            <path d="M10 17l5-5-5-5" />
            <path d="M15 12H3" />
          </svg>
          {{ auth.oidc.buttonLabel }}
        </a>
        <p v-if="oidcError" class="rounded-md bg-red-900/40 px-3 py-2 text-sm text-red-200" role="alert">
          {{ oidcError }}
        </p>
      </div>

      <template v-if="showPassword">
        <div v-if="auth.oidc.enabled" class="my-5 flex items-center gap-3 text-xs uppercase tracking-wider text-ink-400">
          <span class="h-px flex-1 bg-ink-700" />
          oder mit Passwort
          <span class="h-px flex-1 bg-ink-700" />
        </div>
        <form @submit.prevent="submit" class="space-y-4">
          <div>
            <label for="pw" class="label">Passwort</label>
            <input
              id="pw"
              v-model="password"
              type="password"
              autocomplete="current-password"
              class="input"
              :autofocus="!auth.oidc.enabled"
            />
          </div>
          <p v-if="auth.error" class="text-sm text-red-400">{{ auth.error }}</p>
          <button type="submit" :class="auth.oidc.enabled ? 'btn-secondary' : 'btn-primary'" class="w-full" :disabled="busy">
            {{ busy ? 'Anmelden …' : 'Anmelden' }}
          </button>
        </form>
      </template>
    </div>
  </div>
</template>
