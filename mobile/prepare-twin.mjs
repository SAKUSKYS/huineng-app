// Materialize just the TypeScript needed for a given bundle, at known revisions.
// A sibling checkout is an optional git object source. Its working tree stays untouched.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const energy = process.argv.includes('--energy')
const sources = energy ? [
  ['huineng-platform','cdeedd35ba9e1ec4c92161340caf73801cde62ab',
    ['energy','energyCalendar','tariffComparison','tariffExchange','tariffShift','demandAnalysis',
      'tariffRecord','electricityBill','electricityYear','metering','enterpriseAnalysis','enterpriseOperations'].map(name=>'src/'+name+'.ts')],
] : [
  ['huineng-platform','44e8564ff816bc118616fbff0587f8133cdbe1b4',
    ['distributionRoom','model','readingEvidence','pointDisplay','energyCalendar','energy'].map(name=>'src/'+name+'.ts')],
  ['huineng-models','d5b8d2f299ea0c570c493acdcb719aa360a028a4',['src/twin']],
]
const target = resolve(root,energy ? '.qa/energy-sources-v2' : '.qa/twin-sources')
const manifest = JSON.stringify(sources)
if (existsSync(target)) {
  if (readFileSync(join(target,'sources.json'),'utf8')!==manifest)
    throw new Error('依赖版本已变化，请移走旧目录后重新执行。' + target)
  console.log(energy ? '电费依赖已准备好。' : '三维依赖已准备好。')
} else {
  mkdirSync(resolve(root,'.qa'),{recursive:true})
  const temp = mkdtempSync(resolve(root,'.qa/twin-stage-'))
  const git = (dir,...args) => execFileSync('git',['-C',dir,...args],{stdio:['ignore','pipe','inherit'],windowsHide:true})
  for (const [name,sha,paths] of sources) {
    const sibling = resolve(root,'..',name)
    let repo = sibling
    let hasRevision = false
    if (existsSync(join(repo,'.git'))) {
      try { git(repo,'cat-file','-e',sha+'^{commit}'); hasRevision = true } catch {}
    }
    if (!hasRevision) {
      repo = mkdtempSync(resolve(root,'.qa/twin-fetch-'))
      git(repo,'init','--quiet')
      git(repo,'remote','add','origin','https://github.com/SAKUSKYS/'+name+'.git')
      // All required TS blobs at these revisions are under 64 KiB. Skip large models and artwork.
      git(repo,'fetch','--depth=1','--no-tags','--filter=blob:limit=64k','origin',sha)
    }
    const files = git(repo,'ls-tree','-r','--name-only','-z',sha,'--',...paths).toString().split('\0')
      .filter(file=>/^src\/(twin\/)?[a-zA-Z0-9_-]+\.ts$/.test(file))
    if (!files.length || (name==='huineng-platform' && files.length!==paths.length))
      throw new Error(name+' 缺少固定版本的源码')
    mkdirSync(join(temp,'src/twin'),{recursive:true})
    for (const file of files) writeFileSync(join(temp,file),git(repo,'show',sha+':'+file))
    console.log(name,sha.slice(0,7),files.length+' 个文件')
  }
  writeFileSync(join(temp,'sources.json'),manifest)
  renameSync(temp,target)
}
