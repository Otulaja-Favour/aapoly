<script setup>
import tops from '@/assets/tops.jpeg'
</script>

<template>
  <span class="powered">
    <img :src="tops" alt="Techie OnPlatform" class="mark" />
    <span class="text">Built by <strong>TechieOnPlatform</strong></span>
  </span>
</template>

<style scoped>
.powered {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  color: var(--muted);
}
/* tops.jpeg is a lime disc on a black square; crop to the disc. */
.mark {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  object-fit: cover;
  clip-path: circle(45.5% at 50% 50%);
  flex: none;
}
.text strong {
  font-weight: 600;
  color: var(--text);
}
</style>
