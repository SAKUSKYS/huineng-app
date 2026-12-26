// Use integrated sources for joint development or the app's pinned dependency set.
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'

const root = fileURLToPath(new URL('../', import.meta.url))
const sources = [root,resolve(root,'.qa/twin-sources')].find(base=>existsSync(join(base,'src/distributionRoom.ts')))
const models = [sources,resolve(root,'../huineng-models')].find(base=>base && existsSync(join(base,'src/twin/scene.ts')))
if (!sources || !models) throw new Error('请先运行 npm run prepare:3d 获取固定版本的三维依赖。')
const output = resolve(root,'.qa/android-tools/tablet-twin.js')
const runtime = resolve(root,'mobile/twin')
const result = await build({
  root, configFile:false, publicDir:false, logLevel:'warn',
  esbuild:{tsconfigRaw:{compilerOptions:{target:'ES2022',useDefineForClassFields:true}}},
  resolve:{dedupe:['three'],alias:[
    {find:/^\.\.\/(pointDisplay|readingEvidence|energyCalendar|distributionRoom)$/,replacement:resolve(sources,'src').replaceAll('\\','/')+'/$1'},
    {find:/^\.\.?\/projectProfile(?:\.ts)?$/, replacement:join(runtime,'profile.ts')},
    {find:/^\.\.\/\.\.\/src\/twin\//,replacement:resolve(models,'src/twin').replaceAll('\\','/')+'/'},
    {find:/^\.\.\/\.\.\/src\//,replacement:resolve(sources,'src').replaceAll('\\','/')+'/' },
  ]},
  build:{
    write:false, target:'chrome96', minify:'esbuild', sourcemap:false,
    lib:{entry:join(runtime,'renderer.ts'), name:'HuinengTablet', formats:['iife']},
  },
})
const files = (Array.isArray(result) ? result[0] : result).output
if (files.length !== 1 || files[0].type !== 'chunk') throw new Error('Unexpected tablet assets')
await mkdir(resolve(output,'..'), {recursive:true})
await writeFile(output,files[0].code)
console.log('Packaged tablet 3D module ('+Buffer.byteLength(files[0].code)+' bytes)')
