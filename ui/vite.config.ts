import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.INVENTORY_HOST_PORT ?? '3102'}`,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
      '/catalog-api': {
        target: `http://127.0.0.1:${process.env.CATALOG_HOST_PORT ?? '3001'}`,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/catalog-api/, ''),
      },
      '/orders-api': {
        target: 'http://127.0.0.1:3101',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/orders-api/, ''),
      },
      '/analytics-api': {
        target: `http://127.0.0.1:${process.env.ANALYTICS_HOST_PORT ?? '3105'}`,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/analytics-api/, ''),
      },
    },
  },
})
