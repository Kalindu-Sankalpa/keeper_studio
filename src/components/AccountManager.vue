<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { databasePrivileges, tablePrivileges } from '../../shared/accounts'
import type {
  AccountAction,
  AccountDirectory,
  AccountName,
  DatabaseAccount,
  GrantTarget,
} from '../../shared/accounts'
import { api, plain, useStudio } from '../store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const emit = defineEmits<{ close: [] }>()
const studio = useStudio()
const directory = ref<AccountDirectory>()
const selected = ref<DatabaseAccount>()
const grants = ref<string[]>([])
const search = ref('')
const busy = ref(false)
const error = ref('')
const message = ref('')
const panel = ref<'grants' | 'create-user' | 'change-password' | 'create-role' | 'privileges' | 'roles'>(
  'grants',
)
const username = ref('')
const host = ref('localhost')
const password = ref('')
const scope = ref<GrantTarget['scope']>('database')
const database = ref(studio.completionSchema || studio.config?.database || '')
const table = ref('')
const privileges = ref<string[]>([])
const grantOption = ref(false)
const role = ref('')
const adminOption = ref(false)
const readOnly = computed(() => !!studio.config?.readOnly)
const joined = (account: AccountName) => account.user + '@' + account.host
const accountKey = (account: AccountName) => JSON.stringify([account.user, account.host])
const matching = computed(
  () =>
    directory.value?.accounts.filter((account) =>
      joined(account).toLocaleLowerCase().includes(search.value.toLocaleLowerCase()),
    ) || [],
)
const available = computed(() =>
  scope.value === 'global'
    ? directory.value?.privileges || []
    : scope.value === 'table'
      ? tablePrivileges
      : databasePrivileges,
)
const grantTarget = computed((): GrantTarget => {
  if (scope.value === 'global') return { scope: 'global' }
  if (scope.value === 'table') return { scope: 'table', database: database.value, table: table.value }
  return { scope: 'database', database: database.value }
})
const grantTargetReady = computed(
  () => scope.value === 'global' || (!!database.value && (scope.value !== 'table' || !!table.value)),
)
const roleTarget = computed(() => directory.value?.accounts.find((entry) => accountKey(entry) === role.value))
const knownTables = computed(() =>
  studio.entities.filter(
    (entity) => entity.schema === database.value && ['table', 'view'].includes(entity.kind),
  ),
)

function choosePanel(value: typeof panel.value) {
  panel.value = value
  error.value = ''
  message.value = ''
  username.value = ''
  host.value = 'localhost'
  password.value = ''
}
function failure(cause: unknown) {
  error.value = String((cause as Error).message).replace(/^Error invoking remote method '[^']+': Error: /, '')
}
async function load(preferred?: AccountName) {
  directory.value = await api.listAccounts()
  const accounts = directory.value.accounts
  selected.value =
    accounts.find((entry) => preferred && accountKey(entry) === accountKey(preferred)) ||
    accounts.find((entry) => entry.current) ||
    accounts[0]
  await loadGrants()
}
async function loadGrants() {
  grants.value = []
  if (!selected.value) return
  grants.value = await api.accountGrants(
    directory.value?.listingRestricted ? undefined : plain(selected.value),
  )
}
async function refresh() {
  busy.value = true
  error.value = ''
  try {
    await load(selected.value)
  } catch (cause) {
    failure(cause)
  } finally {
    busy.value = false
  }
}
async function select(account: DatabaseAccount) {
  if (busy.value) return
  selected.value = account
  choosePanel('grants')
  busy.value = true
  try {
    await loadGrants()
  } catch (cause) {
    failure(cause)
  } finally {
    busy.value = false
  }
}
async function change(action: AccountAction, label: string, confirmChange = false) {
  if (busy.value || readOnly.value) return
  if (confirmChange && !window.confirm(label + '\n\nAccount: ' + joined(action.account))) return
  busy.value = true
  message.value = ''
  error.value = ''
  try {
    await api.changeAccount(plain(action))
    password.value = ''
    const refreshDirectory =
      action.action !== 'grant' &&
      action.action !== 'revoke' &&
      action.action !== 'grant-role' &&
      action.action !== 'revoke-role'
    if (refreshDirectory) {
      choosePanel('grants')
      await load(action.account)
    } else {
      await loadGrants()
    }
    message.value = label
  } catch (cause) {
    failure(cause)
  } finally {
    busy.value = false
  }
}
function saveCredentials() {
  const account =
    panel.value === 'change-password'
      ? selected.value
      : { user: username.value.trim(), host: host.value.trim() }
  if (!account) return
  if (panel.value === 'create-role') return change({ action: 'create-role', account }, 'Role created')
  const action = panel.value === 'change-password' ? 'change-password' : 'create-user'
  return change(
    { action, account, password: password.value },
    action === 'create-user' ? 'Account created' : 'Password changed',
  )
}
function access(action: 'grant' | 'revoke', revokeDelegation = false) {
  if (!selected.value || !grantTargetReady.value) return
  const rights = revokeDelegation ? ['GRANT OPTION'] : privileges.value
  if (!rights.length) return
  const targetName =
    scope.value === 'global'
      ? 'all databases'
      : scope.value === 'database'
        ? database.value
        : database.value + '.' + table.value
  return change(
    {
      action,
      account: selected.value,
      target: grantTarget.value,
      privileges: privileges.value,
      grantOption: action === 'grant' ? grantOption.value : revokeDelegation,
    },
    (action === 'grant' ? 'Grant ' : 'Revoke ') + rights.join(', ') + ' on ' + targetName,
    true,
  )
}
function changeRole(action: 'grant-role' | 'revoke-role') {
  if (!selected.value || !roleTarget.value) return
  return change(
    { action, account: selected.value, role: roleTarget.value, adminOption: adminOption.value },
    (action === 'grant-role' ? 'Grant role ' : 'Revoke role ') + joined(roleTarget.value),
    true,
  )
}
function accountOperation(action: 'lock' | 'unlock' | 'drop-user' | 'drop-role') {
  if (!selected.value) return
  const labels = {
    lock: 'Lock account',
    unlock: 'Unlock account',
    'drop-user': 'Drop account',
    'drop-role': 'Drop role',
  }
  return change({ action, account: selected.value }, labels[action], true)
}
onMounted(refresh)
</script>

<template>
  <Modal title="Users and privileges" class="admin-dialog" wide @close="!busy && emit('close')">
    <div class="dialog-body admin-layout">
      <aside class="account-list" aria-label="Database accounts">
        <label>Find an account<input v-model="search" placeholder="Name or host" /></label>
        <div class="account-picker" v-scroll-edges>
          <button
            v-for="account in matching"
            :key="accountKey(account)"
            class="account-item plain"
            :class="{ selected: selected && accountKey(selected) === accountKey(account) }"
            :disabled="busy"
            @click="select(account)"
          >
            <Icon :name="account.locked ? 'lock' : 'key'" />
            <span
              >{{ account.user || '(anonymous)' }}<small>{{ account.host }}</small></span
            >
            <small v-if="account.current">Current</small>
          </button>
        </div>
        <div class="schema-controls" v-if="!readOnly">
          <button class="tonal" :disabled="busy" @click="choosePanel('create-user')">
            <Icon name="add" />New user
          </button>
          <button v-if="directory?.roles" :disabled="busy" @click="choosePanel('create-role')">
            New role
          </button>
        </div>
      </aside>
      <section class="account-detail">
        <div v-if="directory?.listingRestricted" class="muted">
          Account listing is restricted on this connection. You can inspect its own grants.
        </div>
        <p v-if="readOnly" class="muted">Read-only connection</p>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <p v-if="message" role="status" class="account-status">{{ message }}</p>
        <form
          v-if="['create-user', 'change-password', 'create-role'].includes(panel)"
          class="account-form"
          @submit.prevent="saveCredentials"
        >
          <h3>
            {{
              panel === 'create-role'
                ? 'Create role'
                : panel === 'create-user'
                  ? 'Create user'
                  : 'Change password for ' + (selected && joined(selected))
            }}
          </h3>
          <div v-if="panel !== 'change-password'" class="schema-columns">
            <label
              >{{ panel === 'create-role' ? 'Role name' : 'User name'
              }}<input v-model="username" required autocomplete="off"
            /></label>
            <label>Host<input v-model="host" required autocomplete="off" /></label>
          </div>
          <label v-if="panel !== 'create-role'"
            >New password<input type="password" v-model="password" required autocomplete="new-password"
          /></label>
          <footer class="actions">
            <button type="button" :disabled="busy" @click="choosePanel('grants')">Cancel</button>
            <button class="primary" :disabled="busy || readOnly">Apply</button>
          </footer>
        </form>
        <template v-else-if="selected">
          <div class="account-heading">
            <div>
              <h3>{{ joined(selected) }}</h3>
              <small v-if="selected.plugin"
                >{{ selected.plugin
                }}<template v-if="selected.locked !== undefined">
                  · {{ selected.locked ? 'Locked' : 'Unlocked' }}</template
                ></small
              >
            </div>
            <button class="icon" aria-label="Refresh accounts" :disabled="busy" @click="refresh">
              <Icon name="refresh" />
            </button>
          </div>
          <div v-if="!readOnly" class="schema-controls" aria-label="Account management">
            <button :class="{ selected: panel === 'grants' }" @click="choosePanel('grants')">
              Current grants
            </button>
            <button :class="{ selected: panel === 'privileges' }" @click="choosePanel('privileges')">
              Privileges
            </button>
            <button
              v-if="directory?.roles"
              :class="{ selected: panel === 'roles' }"
              @click="choosePanel('roles')"
            >
              Roles
            </button>
          </div>
          <template v-if="panel === 'grants'">
            <div class="account-grants" v-scroll-edges>
              <pre v-for="grant in grants" :key="grant">{{ grant }}</pre>
            </div>
            <div v-if="!readOnly" class="schema-controls">
              <button :disabled="busy" @click="choosePanel('change-password')">Change password</button>
              <button v-if="!selected.locked" :disabled="busy" @click="accountOperation('lock')">Lock</button>
              <button v-if="selected.locked !== false" :disabled="busy" @click="accountOperation('unlock')">
                Unlock
              </button>
              <button class="danger" :disabled="busy" @click="accountOperation('drop-user')">
                Drop user
              </button>
              <button
                v-if="directory?.roles"
                class="danger"
                :disabled="busy"
                @click="accountOperation('drop-role')"
              >
                Drop role
              </button>
            </div>
          </template>
          <div v-else-if="panel === 'privileges'" class="account-form">
            <div class="schema-columns">
              <label
                >Scope<select v-model="scope" @change="privileges = []">
                  <option value="global">Global</option>
                  <option value="database">Database</option>
                  <option value="table">Table</option>
                </select></label
              >
              <label v-if="scope !== 'global'"
                >Database<select v-model="database" @change="table = ''">
                  <option value="">Choose database</option>
                  <option v-for="name in studio.databases" :key="name">{{ name }}</option>
                </select></label
              >
              <label v-if="scope === 'table'"
                >Table<input v-model="table" list="privilege-tables" placeholder="Table name" />
                <datalist id="privilege-tables">
                  <option v-for="entity in knownTables" :key="entity.name" :value="entity.name" />
                </datalist>
              </label>
            </div>
            <div class="privilege-options" v-scroll-edges>
              <label v-for="right in available" :key="right" class="check"
                ><input v-model="privileges" type="checkbox" :value="right" />{{ right }}</label
              >
            </div>
            <label class="check"
              ><input v-model="grantOption" type="checkbox" /> Allow this account to grant these
              privileges</label
            >
            <footer class="actions">
              <button :disabled="busy || !grantTargetReady" @click="access('revoke', true)">
                Revoke grant option
              </button>
              <button :disabled="busy || !privileges.length || !grantTargetReady" @click="access('revoke')">
                Revoke
              </button>
              <button
                class="primary"
                :disabled="busy || !privileges.length || !grantTargetReady"
                @click="access('grant')"
              >
                Grant
              </button>
            </footer>
          </div>
          <div v-else class="account-form">
            <label
              >Role<select v-model="role">
                <option value="">Choose a role</option>
                <option
                  v-for="entry in directory?.accounts.filter(
                    (item) => accountKey(item) !== accountKey(selected!),
                  )"
                  :key="accountKey(entry)"
                  :value="accountKey(entry)"
                >
                  {{ joined(entry) }}
                </option>
              </select></label
            >
            <label class="check"
              ><input v-model="adminOption" type="checkbox" /> Allow this account to grant the role</label
            >
            <footer class="actions">
              <button :disabled="busy || !roleTarget" @click="changeRole('revoke-role')">Revoke role</button>
              <button class="primary" :disabled="busy || !roleTarget" @click="changeRole('grant-role')">
                Grant role
              </button>
            </footer>
          </div>
        </template>
        <p v-else-if="busy" class="muted">Loading accounts…</p>
      </section>
    </div>
  </Modal>
</template>
