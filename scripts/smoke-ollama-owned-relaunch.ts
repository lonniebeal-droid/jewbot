/**
 * Live proof that Jewbot can start `ollama serve`, stop that pid, and start
 * it again. The caller must free port 11434 first. This process does not
 * signal a serve it did not start. Not part of `npm test` — the Ollama CI
 * job runs it after stopping the listener that job started.
 */
import {
  autostartOllamaOnBoot,
  LOCAL_OLLAMA_HOST,
  resetOllamaAutostartForTests,
  restartOllamaServe,
} from '../src/modules/llm';

function expect(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function main() {
  resetOllamaAutostartForTests();
  const logs: string[] = [];
  const log = (line: string) => {
    logs.push(line);
    console.log(line);
  };
  const started = await autostartOllamaOnBoot({
    env: {},
    hosts: () => [LOCAL_OLLAMA_HOST],
    log,
  });
  expect(started.attempted === true, `boot did not start serve: ${JSON.stringify(started)}`);
  expect(started.ok === true, `boot failed: ${JSON.stringify(started)}`);
  expect(started.models.length > 0, `boot models empty: ${started.models.join(',')}`);
  expect(logs.some((line) => line.includes('OLLAMA_AUTOSTART_OK')), logs.join('\n') || 'missing ok log');

  const restarted = await restartOllamaServe({
    hosts: () => [LOCAL_OLLAMA_HOST],
    log,
  });
  expect(restarted.attempted === true, `restart did not relaunch: ${JSON.stringify(restarted)}`);
  expect(restarted.ok === true, `restart failed: ${JSON.stringify(restarted)}`);
  expect(restarted.models.length > 0, `restart models empty: ${restarted.models.join(',')}`);
  console.log('smoke-ollama-owned-relaunch: PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
