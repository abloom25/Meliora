// Optional reproducible asset build. The player build uses the checked-in files.
// ZIG_EXE = Zig 0.14.1. node scripts/liora/build.mjs <Liora v0.1.0 source> <native kit>
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const zig = process.env.ZIG_EXE || 'zig'
const source = resolve(process.argv[2])
const kit = resolve(process.argv[3])
const script = dirname(fileURLToPath(import.meta.url))
const destination = resolve(script, '../../public/models/liora')
const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const weights = readFileSync(join(kit, 'models/vocals.liora'))
if (sha256(weights) !== 'e9294ba0356dc739b2c1034fa4fedb3318027257da986ba25c93e619c4918013')
  throw new Error('Expected Liora 0.1.0 native vocals.liora')
if (execFileSync(zig, ['version'], { encoding: 'utf8' }).trim() !== '0.14.1')
  throw new Error('Use Zig 0.14.1')

// WASM only. The bridge owns immutable, 16-byte-aligned weights throughout
// the instance lifetime. Borrow them instead of keeping another 9.57 MiB in
// the linear heap. Pin the exact source, keep the C header and CRC checks,
// and never modify the upstream checkout.
const original = readFileSync(join(source, 'src/native.c'), 'utf8').replaceAll('\r\n', '\n')
if (sha256(original) !== 'a6bfec1b77b31fc42a6d9d34d844127a87b53b29a4359e83a90e473e1aa23bc6')
  throw new Error('Expected unmodified Liora 0.1.0 native.c')
const borrowed = original
  .replace('uint8_t *bank;', 'const uint8_t *bank;')
  .replace('free(m->bank);', '')
  .replace(
    'm->bank = malloc(BANK_BYTES);',
    'm->bank = data && size == 16 + BANK_BYTES ? (const uint8_t *)data + 16 : NULL;',
  )
  .replace('memcpy(m->bank, (const uint8_t *)data + sizeof header, BANK_BYTES);', '')

const scratch = mkdtempSync(join(tmpdir(), 'meliora-liora-'))
try {
  writeFileSync(join(scratch, 'native.c'), borrowed)
  const args = [
    'cc',
    '-target',
    'wasm32-wasi',
    '-mexec-model=reactor',
    '-O3',
    '-flto',
    '-std=c11',
    '-ffp-contract=off',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-Iinclude',
    '-Isrc',
    '-DLIORA_STEMS',
    '-DLIORA_NATIVE',
    '-DLIORA_BUFFER_ONLY',
    '-Wl,--strip-all',
    '-Wl,-z,stack-size=1048576',
    '-Wl,--max-memory=33554432',
    join(script, 'bridge.c'),
    join(scratch, 'native.c'),
    'src/detector.c',
    'src/fft.c',
    'src/rhythm.c',
    'src/visual.c',
    'src/tempo.c',
    'src/voice.c',
    'src/layers.c',
    'src/separator.c',
    'src/dsp.c',
  ]
  const assets = new Map([['vocals-0.1.0.bin', weights]])
  for (const simd of [true, false]) {
    const name = `engine-0.1.0-` + (simd ? 'simd' : 'scalar') + '.wasm'
    const output = join(scratch, name)
    execFileSync(zig, [...args, simd ? '-msimd128' : '-DLIORA_SCALAR', '-o', output], {
      cwd: source,
      stdio: 'inherit',
    })
    const bytes = readFileSync(output)
    if (!WebAssembly.validate(bytes)) throw new Error('Invalid Liora build')
    assets.set(name, bytes)
  }
  mkdirSync(join(destination, 'notices'), { recursive: true })
  for (const [name, bytes] of assets) {
    writeFileSync(join(destination, name), bytes)
    process.stdout.write(`${name} ${bytes.length} ${sha256(bytes)}\n`)
  }
  for (const name of [
    'liora-model.txt',
    'spleeter-LICENSE.txt',
    'spleeter-onnx-LICENSE.txt',
    'spleeter-onnx-NOTICE.txt',
  ])
    copyFileSync(join(source, 'notices', name), join(destination, 'notices', name))
  const { lib_dir, zig_exe } = JSON.parse(execFileSync(zig, ['env'], { encoding: 'utf8' }))
  const notices = [
    join(dirname(zig_exe), 'LICENSE'),
    join(lib_dir, 'libc/musl/COPYRIGHT'),
    ...['LICENSE', 'LICENSE-MIT', 'LICENSE-APACHE', 'LICENSE-APACHE-LLVM'].map((name) =>
      join(lib_dir, 'libc/wasi', name),
    ),
  ]
  writeFileSync(
    join(destination, 'notices/zig-wasi.txt'),
    notices.map((path) => readFileSync(path, 'utf8').trimEnd()).join('\n\n') + '\n',
  )
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
