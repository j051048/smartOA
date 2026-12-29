<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { ElButton, ElDrawer, ElInput, ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, KeyRound, LockKeyhole, UserRound } from '@lucide/vue'
import Workspace from './Workspace.vue'
import InstallApp from './InstallApp.vue'
import { errorText, hasSession, request, setToken } from './api'
import { passwordHint, validPassword, type User } from './office'

const user = ref<User>()
const username = ref('')
const password = ref('')
const currentPassword = ref('')
const newPassword = ref('')
const repeated = ref('')
const changing = ref(false)
const busy = ref(false)
const restoring = ref(hasSession())
const error = ref('')
const passwordError = ref('')

function clearSecrets() {
  password.value = currentPassword.value = newPassword.value = repeated.value = ''
  passwordError.value = ''
}

function leave(message = '') {
  setToken()
  user.value = undefined
  changing.value = false
  username.value = ''
  error.value = message
  clearSecrets()
  ElMessage.closeAll()
  ElMessageBox.close()
  document.title = '登录 · 校园智慧办公'
}
function expired() {
  leave('登录已失效，请重新登录。')
}

onMounted(async () => {
  window.addEventListener('campus:expired', expired)
  if (restoring.value) {
    try { user.value = await request<User>('auth/me') }
    catch (err) { leave(error.value || errorText(err)) }
    finally { restoring.value = false }
  } else document.title = '登录 · 校园智慧办公'
})
onUnmounted(() => window.removeEventListener('campus:expired', expired))

async function login() {
  if (busy.value) return
  error.value = ''
  if (!username.value.trim() || !password.value) {
    error.value = '请输入账号和密码。'
    return
  }
  busy.value = true
  try {
    const result = await request<{token: string; user: User}>('auth/login', {
      username: username.value.trim(), password: password.value,
    })
    if (!result.token || !result.user?.enabled) {
      error.value = '账号不可用，请联系管理员。'
      return
    }
    setToken(result.token)
    user.value = result.user
  } catch (err) { error.value = errorText(err) }
  finally { busy.value = false; clearSecrets() }
}

async function logout() {
  if (busy.value) return
  busy.value = true
  const confirmation = request('auth/logout', {})
  leave()
  try { await confirmation }
  catch { error.value = '本机已退出，未能确认服务器注销。' }
  finally { busy.value = false }
}

async function changePassword() {
  if (busy.value) return
  if (!currentPassword.value || !validPassword(newPassword.value)) {
    passwordError.value = '请输入当前密码，新' + passwordHint
  } else if (newPassword.value !== repeated.value) {
    passwordError.value = '两次输入的新密码不一致。'
  } else if (currentPassword.value === newPassword.value) {
    passwordError.value = '新密码应与当前密码不同。'
  } else {
    busy.value = true
    try {
      await request('auth/password', {currentPassword: currentPassword.value, newPassword: newPassword.value})
      leave()
      ElMessage.success('密码已修改，请重新登录。')
    } catch (err) { passwordError.value = errorText(err) }
    finally { busy.value = false }
  }
}
</script>

<template>
  <div v-if="restoring" class="login-shell"><p>正在验证登录状态…</p></div>
  <main v-else-if="!user" class="login-shell">
    <div class="login-wrap">
      <section class="login-intro">
        <div><img src="/emblem.svg" width="44" height="44" alt="" />校园智慧办公</div>
        <h1>教职工工作台</h1>
        <p>处理待办，跟进报账，安排每一天。</p>
      </section>
      <form class="login-form" @submit.prevent="login">
        <h2>账号登录</h2>
        <p class="login-pwa-note">无需安装微信，浏览器可直接用校园账号（职工账号）和密码登录，也可安装到桌面使用。</p>
        <label for="username">职工账号</label>
        <ElInput id="username" v-model="username" name="username" autocomplete="username" maxlength="32"
          placeholder="请输入账号" size="large" :prefix-icon="UserRound" />
        <label for="password">密码</label>
        <ElInput id="password" v-model="password" name="password" type="password" autocomplete="current-password"
          show-password placeholder="请输入密码" size="large" :prefix-icon="LockKeyhole" />
        <p v-if="error" class="error hint" role="alert">{{ error }}</p>
        <ElButton id="login" type="primary" native-type="submit" size="large" :loading="busy">
          登录工作台 <ArrowRight :size="17" />
        </ElButton>
        <div class="login-note"><KeyRound :size="16" /><p>本机演示账号请查看项目文件<br /><code>.local/campus-accounts.txt</code></p></div>
      </form>
    </div>
  </main>
  <template v-else>
    <Workspace :user="user" @logout="logout" @password="changing = true" @unbound="leave(); ElMessage.success('已解除微信绑定，请重新登录。')" />
    <ElDrawer v-model="changing" title="修改密码" size="min(430px, 100%)" @closed="clearSecrets">
      <form class="editor" @submit.prevent="changePassword">
        <label>当前密码<input id="current-password" v-model="currentPassword" type="password" autocomplete="current-password" required /></label>
        <label>新密码<input id="new-password" v-model="newPassword" type="password" autocomplete="new-password" required /></label>
        <label>重复新密码<input id="repeat-password" v-model="repeated" type="password" autocomplete="new-password" required /></label>
        <p>{{ passwordHint }} 修改后请重新登录。</p>
        <p v-if="passwordError" role="alert" class="error">{{ passwordError }}</p>
        <ElButton type="primary" native-type="submit" :loading="busy">确认修改</ElButton>
      </form>
    </ElDrawer>
  </template>
  <InstallApp />
</template>
