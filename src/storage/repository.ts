import { initialState, validateState, type State } from '../domain/model';
export interface Store { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; clear(): Promise<void> }
export class FutureSchemaError extends Error {}
export function migrate(value: unknown): State {
  if (value && typeof value === 'object' && 'schemaVersion' in value) {
    if (typeof value.schemaVersion === 'number' && value.schemaVersion > 1) throw new FutureSchemaError('新しい版のデータです。拡張機能を更新してください。');
    if (value.schemaVersion === 0) return validateState({ ...value, schemaVersion: 1, revision: 0 });
  }
  return validateState(value);
}
export class Repository {
  warning?: string;
  constructor(readonly store: Store) {}
  async read(): Promise<State> {
    const raw = await this.store.get('state');
    if (raw === undefined) {
      const backup = await this.store.get('backup');
      if (backup !== undefined) { this.warning = '直前の保存データから復旧しました。'; return migrate(backup); }
      return initialState();
    }
    try { return migrate(raw); } catch (error) {
      if (error instanceof FutureSchemaError) throw error;
      const backup = await this.store.get('backup');
      try { const s = migrate(backup); this.warning = '保存データの破損を検出し、直前のデータから復旧しました。'; return s; }
      catch { throw new Error('保存データを読み込めません。タブは変更していません。バックアップJSONの用意を確認し、設定をリセットしてください。'); }
    }
  }
  async save(state: State, purgeBackup = false): Promise<void> {
    const next = validateState({ ...state, revision: state.revision + 1, updatedAt: Date.now() });
    if (purgeBackup) await this.store.set('backup', next);
    else {
      const previous = await this.store.get('state');
      if (previous !== undefined) {
        let valid: State | undefined;
        try { valid = migrate(previous); } catch (e) { if (e instanceof FutureSchemaError) throw e; }
        if (valid) await this.store.set('backup', valid);
      }
    }
    await this.store.set('state', next);
    const readback = migrate(await this.store.get('state'));
    if (JSON.stringify(readback) !== JSON.stringify(next)) throw new Error('保存結果を確認できません。処理を中止しました。');
    state.revision = next.revision; state.updatedAt = next.updatedAt;
  }
}
