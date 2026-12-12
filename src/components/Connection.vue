<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api, plain, useStudio } from '../store'
import { defaults, enginePorts, parseUrl, type DatabaseEngine } from '../../shared/types'
import Modal from './Modal.vue'
import Icon from './Icon.vue'
const studio = useStudio(),
  form = ref(defaults()),
  section = ref('General'),
  busy = ref(''),
  urlOpen = ref(false),
  url = ref('')
const list = ref<Awaited<ReturnType<typeof api.listConnections>>>([]),
  groups = ref<Record<string, typeof list.value>>({})
async function reload() {
  list.value = await api.listConnections()
  groups.value = list.value.reduce<typeof groups.value>((all, c) => {
    ;(all[c.folder || 'Ungrouped'] ??= []).push(c)
    return all
  }, Object.create(null))
}
async function select(id: string) {
  try {
    const out = await api.getConnection(id)
    form.value = out.config
    section.value = 'General'
    if (out.warning) studio.notify(out.warning)
  } catch (e) {
    studio.report(e)
  }
}
function reset() {
  form.value = defaults()
  section.value = 'General'
}
async function pick(kind: 'sqlite' | 'certificate', accept: (path: string) => void) {
  try {
    const path = await api.pick(kind)
    if (path) accept(path)
  } catch (e) {
    studio.report(e)
  }
}
async function action(op: string) {
  busy.value = op
  studio.error = ''
  const c = plain(form.value)
  c.name = c.name.trim() || (c.engine === 'sqlite' && c.database.split('/').pop()) || c.host
  if (c.engine === 'postgres') c.maintenanceDatabase ||= c.database || undefined
  if (c.engine !== 'sqlite') c.database = c.engine === 'redis' ? '0' : ''
  try {
    if (op === 'Connect') await studio.connect(c)
    if (op === 'Test connection') {
      const out = await api.test(c)
      studio.notify(out.version + ' · ' + out.latency + ' ms')
    }
    if (op === 'Save') {
      const data = await api.saveConnection(c)
      form.value.id = data.id
      form.value.name = c.name
      await reload()
      studio.notify(data.warning || 'Connection saved')
    }
    if (op === 'Delete' && confirm('Delete ' + c.name + ' from saved connections?')) {
      await api.removeConnection(c.id)
      reset()
      await reload()
    }
  } catch (e) {
    studio.report(e)
  } finally {
    busy.value = ''
  }
}
function importUrl() {
  try {
    form.value = parseUrl(url.value)
    section.value = 'General'
    urlOpen.value = false
  } catch (e) {
    studio.report(e)
  }
}
onMounted(() => reload().catch(studio.report))

function chooseEngine(selected: DatabaseEngine) {
  if (form.value.engine === selected) return
  form.value.engine = selected
  form.value.port = selected === 'sqlite' ? defaults().port : enginePorts[selected]
  form.value.database = selected === 'redis' ? '0' : ''
  form.value.maintenanceDatabase = undefined
  if (selected === 'mongodb') {
    form.value.mongo ??= { srv: false, authDatabase: '' }
    form.value.ssh.enabled = false
  }
  section.value = 'General'
}
function toggleSrv() {
  if (form.value.mongo?.srv) form.value.ssl.enabled = true
}
</script>
<template>
  <div class="connection-layout">
    <aside class="profiles" v-scroll-edges>
      <div class="panel-title">
        <span>Connections</span
        ><button class="icon create-table" title="New connection" aria-label="New connection" @click="reset">
          <Icon name="add" />
        </button>
      </div>
      <div v-if="!list.length" class="empty-profiles">Saved connections appear here.</div>
      <template v-for="(items, group) in groups" :key="group">
        <div class="group-name">{{ group }}</div>
        <button
          v-for="profile in items"
          :key="profile.id"
          class="profile"
          :class="{ selected: form.id === profile.id }"
          @click="select(profile.id)"
        >
          <i class="dot" :style="{ background: profile.color }"></i><span>{{ profile.name }}</span
          ><small>{{ profile.engine }}</small>
        </button>
      </template>
      <template v-if="list.some((c) => c.lastUsed)">
        <div class="group-name">Recent</div>
        <button
          v-for="profile in [...list]
            .filter((c) => c.lastUsed)
            .sort((a, b) => b.lastUsed - a.lastUsed)
            .slice(0, 5)"
          :key="profile.id"
          class="profile"
          @click="select(profile.id)"
        >
          <i class="dot" :style="{ background: profile.color }"></i>{{ profile.name }}
        </button>
      </template>
    </aside>
    <main class="connection-main" v-scroll-edges>
      <div class="setup">
        <div class="setup-heading">
          <div class="mark"><Icon name="database" /></div>
          <div>
            <h1>{{ form.id ? 'Edit connection' : 'New connection' }}</h1>
            <p>Choose a database engine and enter its connection details.</p>
          </div>
          <button @click="urlOpen = true"><Icon name="link" />Import URL</button>
        </div>
        <div class="engines">
          <button
            v-for="item in [
              ['sqlite', 'SQLite', 'folder_open'],
              ['postgres', 'PostgreSQL', 'dns'],
              ['mysql', 'MySQL / MariaDB', 'database'],
              ['mongodb', 'MongoDB', 'data_object'],
              ['redis', 'Redis', 'key'],
            ] as const"
            :key="item[0]"
            :class="{ chosen: form.engine === item[0] }"
            :aria-pressed="form.engine === item[0]"
            @click="chooseEngine(item[0])"
          >
            <span class="engine-mark"><Icon :name="item[2]" /></span>
            <span>{{ item[1] }}</span>
            <span v-if="form.engine === item[0]" class="engine-check"><Icon name="check" /></span>
          </button>
        </div>
        <form class="setup-card" @submit.prevent="action('Connect')">
          <nav class="segments" aria-label="Connection settings">
            <button
              v-for="name in form.engine === 'sqlite'
                ? ['General', 'Appearance']
                : form.engine === 'mongodb'
                  ? ['General', 'SSL/TLS', 'Appearance']
                  : ['General', 'SSL/TLS', 'SSH tunnel', 'Appearance']"
              :key="name"
              type="button"
              :class="{ selected: name === section }"
              @click="section = name"
            >
              {{ name }}
            </button>
          </nav>
          <div class="form-grid" v-if="section === 'General'">
            <label class="span-2"
              >Connection name<input v-model="form.name" placeholder="e.g. Local development"
            /></label>
            <label class="span-2" v-if="form.engine === 'sqlite'"
              >Database file<span class="input-row"
                ><input v-model="form.database" placeholder="/path/to/database.sqlite" /><button
                  type="button"
                  @click="pick('sqlite', (p) => (form.database = p))"
                >
                  Browse…
                </button></span
              ></label
            >
            <template v-else>
              <label v-if="form.engine === 'mongodb' && form.mongo" class="check span-2">
                <input v-model="form.mongo.srv" type="checkbox" @change="toggleSrv" /> Use DNS SRV
              </label>
              <label :class="{ 'span-2': form.engine === 'mongodb' && form.mongo?.srv }"
                >Host<input v-model="form.host"
              /></label>
              <label v-if="form.engine !== 'mongodb' || !form.mongo?.srv">
                Port<input v-model.number="form.port" type="number" min="1" max="65535" />
              </label>
              <label>User<input v-model="form.username" /></label
              ><label>Password<input type="password" v-model="form.password" /></label>
              <label v-if="form.engine === 'mongodb' && form.mongo" class="span-2">
                Authentication database<input
                  v-model="form.mongo.authDatabase"
                  placeholder="Server default"
                />
              </label>
            </template>
            <label class="check span-2"
              ><input v-model="form.readOnly" type="checkbox" /> Connect in read-only mode</label
            >
          </div>
          <div class="form-grid" v-else-if="section === 'SSL/TLS'">
            <label class="check span-2"
              ><input v-model="form.ssl.enabled" type="checkbox" /> Enable SSL/TLS</label
            >
            <label class="check span-2"
              ><input v-model="form.ssl.rejectUnauthorized" type="checkbox" /> Verify server
              certificate</label
            >
            <label
              v-for="[key, text] in [
                ['ca', 'CA certificate'],
                ['cert', 'Client certificate'],
                ['key', 'Client key'],
              ] as const"
              v-show="form.engine !== 'mongodb' || key !== 'key'"
              :key="key"
              class="span-2"
              >{{ form.engine === 'mongodb' && key === 'cert' ? 'Client certificate and key (PEM)' : text
              }}<span class="input-row"
                ><input v-model="form.ssl[key]" /><button
                  type="button"
                  @click="pick('certificate', (p) => (form.ssl[key] = p))"
                >
                  Browse…
                </button></span
              ></label
            >
          </div>
          <div class="form-grid" v-else-if="section === 'SSH tunnel'">
            <label class="check span-2"
              ><input v-model="form.ssh.enabled" type="checkbox" /> Enable SSH tunnel</label
            >
            <label>SSH host<input v-model="form.ssh.host" /></label
            ><label>SSH port<input v-model.number="form.ssh.port" type="number" /></label>
            <label>SSH user<input v-model="form.ssh.username" /></label
            ><label
              >Authentication<select v-model="form.ssh.method">
                <option value="agent">SSH agent</option>
                <option value="password">Password</option>
                <option value="key">Private key</option>
              </select></label
            >
            <label class="span-2"
              >Trusted host fingerprint<input v-model="form.ssh.fingerprint" placeholder="SHA256:…"
            /></label>
            <label v-if="form.ssh.method === 'password'" class="span-2"
              >SSH password<input type="password" v-model="form.ssh.password"
            /></label>
            <template v-if="form.ssh.method === 'key'"
              ><label class="span-2"
                >Private key<span class="input-row"
                  ><input v-model="form.ssh.key" /><button
                    type="button"
                    @click="pick('certificate', (p) => (form.ssh.key = p))"
                  >
                    Browse…
                  </button></span
                ></label
              ><label class="span-2">Passphrase<input type="password" v-model="form.ssh.passphrase" /></label
            ></template>
          </div>
          <div class="form-grid" v-else>
            <label>Folder<input v-model="form.folder" placeholder="e.g. Development" /></label
            ><label>Connection color<input v-model="form.color" type="color" /></label>
          </div>
          <footer class="setup-actions">
            <button v-if="form.id" class="danger" type="button" :disabled="!!busy" @click="action('Delete')">
              Delete</button
            ><span class="spacer"></span
            ><button type="button" :disabled="!!busy" @click="action('Test connection')">
              Test connection</button
            ><button type="button" :disabled="!!busy" @click="action('Save')">Save</button
            ><button class="primary" :disabled="!!busy">
              {{ busy || 'Connect' }}<Icon name="arrow_forward" />
            </button>
          </footer>
        </form>
      </div>
    </main>
    <Modal v-if="urlOpen" title="Import connection URL" @close="urlOpen = false"
      ><form class="dialog-body" @submit.prevent="importUrl">
        <label
          >Connection URL<input v-model="url" autofocus placeholder="e.g. mongodb://localhost:27017/dev"
        /></label>
        <footer class="actions">
          <button type="button" @click="urlOpen = false">Cancel</button
          ><button class="primary">Use URL</button>
        </footer>
      </form></Modal
    >
  </div>
</template>
