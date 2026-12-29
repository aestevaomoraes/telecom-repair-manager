import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = fileURLToPath(new URL('../scripts', import.meta.url)).replaceAll('\\', '/');

// Montados em partes para que este arquivo não dispare o próprio hook.
const FAKE = 'A1b2'.repeat(10);
const SECRETS = {
  'chave privada': ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' '),
  'token ghp_': `ghp${'_'}${FAKE}`,
  'token gho_': `gho${'_'}${FAKE}`,
  'token ghu_': `ghu${'_'}${FAKE}`,
  'token ghs_': `ghs${'_'}${FAKE}`,
  'token ghr_': `ghr${'_'}${FAKE}`,
  'token ghs_ longo': `ghs${'_'}12345_${FAKE}`,
  'token github_pat_': `github${'_pat_'}${FAKE}`,
  'chave sk-': `key = "sk${'-'}proj-${FAKE}"`,
  'chave AKIA': `AK${'IA'}ABCDEFGHIJKLMNOP`,
};

let repo;
const git = (...args) =>
  spawnSync('git', ['-c', `core.hooksPath=${HOOKS}`, ...args], { cwd: repo, encoding: 'utf8' });
const hook = () => git('hook', 'run', 'pre-commit');
const audit = () => git('hook', 'run', 'pre-commit', '--', '--history');

function stage(file, content) {
  writeFileSync(path.join(repo, file), content);
  assert.equal(git('add', '-f', file).status, 0);
}

const unstage = (file) => {
  git('rm', '-q', '--cached', '-f', file);
  rmSync(path.join(repo, file));
};

before(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'trm-hook-'));
  git('init', '-q');
  git('config', 'user.name', 'Teste');
  git('config', 'user.email', 'teste@exemplo.invalid');
});
after(() => rmSync(repo, { recursive: true, force: true }));

describe('pre-commit: segredos', () => {
  it('aceita texto comum parecido com os padrões', () => {
    stage('ok.css', '.mask-image-gradient-to-bottom-right { } /* task-list-item-checkbox-input */');
    const result = hook();
    assert.equal(result.status, 0, result.stderr);
  });

  for (const [name, secret] of Object.entries(SECRETS)) {
    it(`bloqueia ${name} sem imprimir o valor`, () => {
      stage('config.txt', `valor: ${secret}\n`);
      const result = hook();
      unstage('config.txt');
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /possível segredo/);
      assert.ok(!result.stderr.includes(FAKE));
    });
  }

  it('bloqueia .env forçado ao índice e aceita .env.example', () => {
    stage('.env.example', 'CHAVE=\n');
    assert.equal(hook().status, 0);
    stage('.env', 'CHAVE=x\n');
    const result = hook();
    unstage('.env');
    assert.match(result.stderr, /\.env/);
    assert.notEqual(result.status, 0);
  });

  it('a auditoria encontra segredo já removido, só presente no histórico', () => {
    stage('antigo.txt', SECRETS['token ghp_']);
    assert.equal(git('commit', '-q', '--no-verify', '-m', 'com segredo').status, 0);
    git('rm', '-q', 'antigo.txt');
    assert.equal(git('commit', '-q', '-m', 'remove').status, 0);
    const result = audit();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /antigo\.txt: possível segredo/);
  });
});
