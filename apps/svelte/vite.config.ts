import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [tailwindcss(), svelte()],
  server: {
    port: 3005,
    host: '0.0.0.0',
    fs:{deny:['.env','.env.*','**/.env','**/.env.*','**/private/**','**/secrets/**','**/*.{crt,pem,sqlite,db}','**/.git/**']},
    proxy: {
      '^/api/connectors/wise/': {
        target:process.env.WISE_LOCAL==='1'?'http://127.0.0.1:4511':'https://api.vaulttrack.org',
        changeOrigin:true,
        configure(proxy){proxy.on('proxyReq',req=>{req.removeHeader('cookie');req.removeHeader('origin')})},
        bypass(req){
          const host=req.headers.host??'';
          if(!/^(?:localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ||
             (req.headers.origin && req.headers.origin!=='http://'+host))return false;
        }
      },
      '^/api/': {
        target: 'https://api.vaulttrack.org',
        changeOrigin: true,
        bypass(req) {
          const host = req.headers.host ?? '';
          if (!/^(?:localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ||
              (req.headers.origin && req.headers.origin !== 'http://' + host)) return false;
        },
        configure(proxy) {
          proxy.on('proxyReq', (request) => {
            request.removeHeader('cookie');
            request.removeHeader('origin');
          });
        },
      },
    },
  },
});
