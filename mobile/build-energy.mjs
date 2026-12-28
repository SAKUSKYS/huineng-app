// Keep the station's tariff calendars, interval handling and decimal rounding
// identical on both clients. Only this small local bundle runs in the WebView.
import { build } from 'vite'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const joint = existsSync(resolve(root,'src/electricityYear.ts'))
if (!joint) execFileSync(process.execPath,['mobile/prepare-twin.mjs','--energy'],{cwd:root,stdio:'inherit',windowsHide:true})
const source = resolve(root, joint ? 'src' : '.qa/energy-sources/src')
const target = resolve(root,'.qa/android-tools')
const entry = resolve(root,'mobile/energy.ts')
const result = await build({
  root, configFile:false, publicDir:false, logLevel:'warn',
  resolve:{alias:[{ find:/^\.\.\/src\//,replacement:source.replaceAll('\\','/')+'/' }]},
  build:{write:false,target:'chrome96',minify:'esbuild',sourcemap:false,
    lib:{entry,name:'HuinengEnergy',formats:['iife']}},
})
const files = (Array.isArray(result) ? result[0] : result).output
if (files.length !== 1 || files[0].type !== 'chunk') throw new Error('Unexpected energy assets')
mkdirSync(target,{recursive:true})
writeFileSync(resolve(target,'energy-core.js'),files[0].code)
console.log('Packaged electricity analysis ('+Buffer.byteLength(files[0].code)+' bytes)')
