<!-- frontend/src/components/erp/FormField.vue -->
<!-- 表单字段展示项：用于解析结果里的 label/value 单元格 -->
<template>
  <div class="form-field-item">
    <div class="ff-label">{{ label }}</div>
    <div class="ff-value" :class="{ highlight }">{{ value }}</div>
  </div>
</template>

<script setup>
defineProps({
  label: { type: String, required: true },
  value: { type: [String, Number], default: '' },
  highlight: { type: Boolean, default: false },
})
</script>

<style scoped>
.form-field-item {
  padding: 12px 20px;
  background: var(--color-surface);
}

.ff-label {
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--color-text-muted);
  margin-bottom: 4px;
}

.ff-value {
  font-size: 13px;
  font-weight: 500;
  color: var(--color-text);
}

.ff-value.highlight {
  color: var(--color-primary);
  font-size: 15px;
  font-weight: 700;
}
</style>
