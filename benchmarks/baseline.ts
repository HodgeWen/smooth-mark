/**
 * 把指定提交的 src 副本导出到仓库外临时目录，供 benchmarks/compare.ts 作为基线动态导入。
 *
 * 用法：bun benchmarks/baseline.ts [commit]   # commit 缺省 9c54235（性能基线起点）
 * 输出副本的 src/index.ts 路径（一行）；副本位于系统临时目录，不提交进仓库。
 */
export {}

const commit = Bun.argv[2] ?? '9c54235'

/** 运行命令并返回 trim 后的标准输出；失败时打印 stderr 并抛错退出。 */
function run(command: readonly string[], options?: { cwd?: string }): string {
  const result = Bun.spawnSync(command, options)
  if (!result.success) {
    console.error(result.stderr.toString())
    throw new Error(`命令失败（exit ${result.exitCode}）: ${command.join(' ')}`)
  }
  return result.stdout.toString().trim()
}

const repoRoot = run(['git', 'rev-parse', '--show-toplevel'])
const target = run(['mktemp', '-d', '/tmp/smooth-mark-baseline-XXXXXX'])

const archive = Bun.spawnSync(['git', 'archive', commit, 'src'], { cwd: repoRoot })
if (!archive.success) {
  console.error(archive.stderr.toString())
  throw new Error(`无法从提交 ${commit} 导出 src`)
}
// Bun.spawnSync 的 input 在当前版本不生效，tar 流先落盘再解包
const tarPath = `${target}/baseline.tar`
await Bun.write(tarPath, archive.stdout)
run(['tar', '-xf', tarPath, '-C', target])
run(['rm', tarPath])
console.log(`${target}/src/index.ts`)
