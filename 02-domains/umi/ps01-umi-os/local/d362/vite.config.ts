import {fileURLToPath} from 'node:url';
import {defineConfig,normalizePath} from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import {workbenchPwa} from '../../apps/web/pwa-plugin.ts';

// Use the same client capabilities and shell construction as the frozen D362
// daily build. The original Vite entry loads a host-specific credential file.
process.env.MWB_DAILY_CORE_WRITES='1';
const clientRoot=normalizePath(fileURLToPath(new URL('../../apps/web/src',import.meta.url)))+'/';
const bindings=fileURLToPath(new URL('../../apps/web/production-react.mjs',import.meta.url));
export default defineConfig(({command})=>({
  root:'apps/web',
  envDir:false,
  envPrefix:'PUBLIC_',
  define:{
    'import.meta.env.MWB_DAILY_CORE_WRITES':'true',
    'import.meta.env.MWB_READ_ONLY_VIEW':'true',
    'import.meta.env.MWB_DAILY_MODE':'false',
  },
  resolve:{alias:{
    '@workbench/render/jsx-runtime':fileURLToPath(new URL('../../apps/web/production-jsx.ts',import.meta.url)),
    // JSX with a key after spread uses React.createElement.
    '@workbench/render':'react',
  }},
  plugins:[
    // Direct bindings only for our own client. React DOM, JSX factories and
    // the binding module itself continue to resolve the original package.
    {name:'daily-react-bindings',apply:'build',enforce:'pre',
      resolveId(source,importer){
        if(source!=='react'||!importer||process.env.NODE_ENV!=='production')return;
        const id=normalizePath(importer);
        if(id.startsWith(clientRoot)&&/^[^/]+\.tsx?$/.test(id.slice(clientRoot.length)))return bindings;
      },
    },
    react(command==='build'&&process.env.NODE_ENV==='production'
      ?{jsxImportSource:'@workbench/render'}:{}),
    tailwind(),
    workbenchPwa(),
  ],
  build:{outDir:'dist',sourcemap:false},
}));
