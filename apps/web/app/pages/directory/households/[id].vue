<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from '#imports';
import type { HouseholdDetailDto } from '@ward-comms/validation';
import { useApiClient } from '~/composables/useApiClient';

type PageState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'loaded'; household: HouseholdDetailDto };

const route = useRoute();
const householdId = route.params.id as string;
const client = useApiClient();
const { canUseArea } = useAppNavigation();
const canEdit = computed(() => canUseArea('directoryWrite'));

const pageState = ref<PageState>({ kind: 'loading' });
const actionError = ref<string | null>(null);

const editName = ref('');
const editAddressLine1 = ref('');
const editCity = ref('');
const editState = ref('');
const editPostalCode = ref('');
const successMessage = ref<string | null>(null);

async function load(): Promise<void> {
  pageState.value = { kind: 'loading' };
  try {
    const household = await client.getHousehold(householdId);
    pageState.value = { kind: 'loaded', household };
    editName.value = household.name;
    editAddressLine1.value = household.addressLine1 ?? '';
    editCity.value = household.city ?? '';
    editState.value = household.state ?? '';
    editPostalCode.value = household.postalCode ?? '';
  } catch (error) {
    pageState.value = {
      kind: 'error',
      message: apiErrorMessage(error, 'Unable to load household.'),
    };
  }
}

onMounted(async () => {
  await load();
});

async function saveBasicInfo(): Promise<void> {
  actionError.value = null;
  successMessage.value = null;
  try {
    const household = await client.updateHousehold(householdId, {
      name: editName.value,
      addressLine1: editAddressLine1.value || null,
      city: editCity.value || null,
      state: editState.value || null,
      postalCode: editPostalCode.value || null,
    });
    pageState.value = { kind: 'loaded', household };
    successMessage.value = 'Household saved.';
  } catch (error) {
    actionError.value = apiErrorMessage(error, 'Unable to save household.');
  }
}

async function archiveHousehold(): Promise<void> {
  actionError.value = null;
  try {
    await client.archiveHousehold(householdId);
    await load();
  } catch (error) {
    actionError.value = apiErrorMessage(error, 'Unable to archive household.');
  }
}

async function restoreHousehold(): Promise<void> {
  actionError.value = null;
  successMessage.value = null;
  try {
    await client.restoreHousehold(householdId);
    await load();
  } catch (error) {
    actionError.value = apiErrorMessage(error, 'Unable to mark the household active.');
  }
}
</script>

<template>
  <main class="household-page">
    <p><NuxtLink to="/directory/households">&larr; Back to households</NuxtLink></p>

    <p v-if="pageState.kind === 'loading'">Loading…</p>
    <p v-else-if="pageState.kind === 'error'" role="alert" class="household-page__error">{{ pageState.message }}</p>

    <template v-else-if="pageState.kind === 'loaded'">
      <header class="household-page__header">
        <h1>{{ pageState.household.name }}</h1>
        <span v-if="!pageState.household.isActive" class="household-page__tag">Inactive</span>
      </header>

      <p v-if="actionError" role="alert" class="household-page__error">{{ actionError }}</p>
      <UiAlertBanner v-if="successMessage" tone="success">{{ successMessage }}</UiAlertBanner>
      <UiAlertBanner v-if="!canEdit" tone="info">You can view this household but your role can’t change it.</UiAlertBanner>

      <section aria-labelledby="household-info-heading">
        <h2 id="household-info-heading">Household info</h2>
        <form class="household-page__form" novalidate @submit.prevent="saveBasicInfo">
          <fieldset class="plain-fieldset" :disabled="!canEdit">
          <label for="edit-name">Name</label>
          <input id="edit-name" v-model="editName" type="text" required />

          <label for="edit-address">Address</label>
          <input id="edit-address" v-model="editAddressLine1" type="text" />

          <label for="edit-city">City</label>
          <input id="edit-city" v-model="editCity" type="text" />

          <label for="edit-state">State</label>
          <input id="edit-state" v-model="editState" type="text" />

          <label for="edit-postal-code">Postal code</label>
          <input id="edit-postal-code" v-model="editPostalCode" type="text" />

          <button v-if="canEdit" type="submit">Save</button>
          </fieldset>
        </form>

        <button v-if="canEdit && pageState.household.isActive" type="button" @click="archiveHousehold">Mark inactive</button>
        <button v-else-if="canEdit" type="button" @click="restoreHousehold">Mark active</button>
      </section>

      <section aria-labelledby="members-heading">
        <h2 id="members-heading">Members</h2>
        <ul class="household-page__list">
          <li v-for="member in pageState.household.members" :key="member.personId">
            <NuxtLink :to="`/directory/people/${member.personId}`">{{ member.displayName }}</NuxtLink>
            ({{ householdRoleLabel(member.householdRole) }})
            <span v-if="member.isMinor" class="household-page__tag household-page__tag--minor">Minor</span>
          </li>
          <li v-if="pageState.household.members.length === 0">No current members. Add members from a person's page.</li>
        </ul>
      </section>
    </template>
  </main>
</template>

<style scoped>
.household-page {
  max-width: 36rem;
  margin: 2rem auto;
  padding: 0 1rem 3rem;
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}

.household-page__header {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
}

.household-page__form {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  max-width: 24rem;
  margin-bottom: 0.75rem;
}

.household-page__form input {
  padding: 0.5rem;
  border: 1px solid #57606a;
  border-radius: 0.375rem;
}

.household-page__list {
  list-style: none;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.household-page__list li {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem;
  border: 1px solid #d0d7de;
  border-radius: 0.375rem;
}

.household-page__tag {
  font-size: 0.75rem;
  padding: 0.125rem 0.5rem;
  border-radius: 999px;
  background: #eaeef2;
  border: 1px solid #57606a;
}

.household-page__tag--minor {
  background: #fff8c5;
  border-color: #9a6700;
}

.household-page__error {
  color: #cf222e;
  font-weight: 600;
}

button {
  cursor: pointer;
}

a:focus-visible,
button:focus-visible,
input:focus-visible {
  outline: 2px solid #0969da;
  outline-offset: 2px;
}
</style>
