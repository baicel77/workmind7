<!-- frontend/src/App.vue -->
<!-- 根布局：登录页独立，登录后才是「侧边栏 + 顶栏 + 内容区」 -->
<template>
  <div class="app-layout" :data-theme="theme">
    <!-- 公开页（登录/注册）：不显示侧边栏和顶栏 -->
    <div v-if="isPublic" class="public-area">
      <RouterView />
    </div>

    <!-- 登录后的主布局 -->
    <template v-else>
      <AppSidebar />
      <div class="main-area">
        <AppHeader />
        <main class="page-content">
          <RouterView />
        </main>
      </div>
    </template>

    <!-- 全局 Toast 提示 -->
    <ToastList />
  </div>
</template>

<script setup>
import { computed, onMounted } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import AppSidebar from '@/components/layout/AppSidebar.vue'
import AppHeader from '@/components/layout/AppHeader.vue'
import ToastList from '@/components/common/ToastList.vue'
import { useAppStore } from '@/stores/app.js'
import { useUserStore } from '@/stores/user.js'

const appStore = useAppStore()
const userStore = useUserStore()
const route = useRoute()

const theme = computed(() => appStore.theme)
const isPublic = computed(() => route.meta.public === true)

// 刷新页面后：有 token 但内存里没有用户信息，补拉一次
onMounted(() => {
  userStore.fetchMe()
})
</script>

<style scoped>
.app-layout {
  display: flex;
  width: 100%;
  height: 100vh;
  overflow: hidden;
  background: var(--color-bg);
  color: var(--color-text);
}

.public-area {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
}

.main-area {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-width: 0;  /* 防止 flex 子元素溢出 */
}

.page-content {
  flex: 1;
  overflow: hidden;   /* 各页面自己管理内部滚动 */
}
</style>
