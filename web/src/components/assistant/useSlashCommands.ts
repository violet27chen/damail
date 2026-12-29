import { useMemo, useState } from 'react';
import type { AiEffort, AiProvider } from '../../api';
import { t } from '../../i18n';
import {
  EFFORTS_BY_PROVIDER,
  MODEL_SEP,
  allModels,
  isDefaultArg,
  matchModels,
  parseEffortArg,
  type ModelOptionsData,
  type SlashCommand,
} from '../../lib/assistantCommands';
import type { ChoiceItem } from './ChoiceModal';

export type CommandPicker = { kind: 'model' | 'think'; query: string };

/** 助手里 /model、/think 指令的公共逻辑：解析参数、切换模型/思考强度，必要时弹出选择框 */
export function useSlashCommands({
  opts,
  modelValue,
  effortValue,
  provider,
  setPick,
  setEffort,
  notify,
}: {
  opts?: ModelOptionsData;
  /** 当前生效的模型下拉值（渠道 + 分隔符 + 模型），空串表示默认 */
  modelValue: string;
  /** 当前生效的思考强度，空串表示默认 */
  effortValue: string;
  provider: AiProvider;
  setPick: (v: string) => void;
  setEffort: (v: string) => void;
  notify: (kind: 'success' | 'error', text: string) => void;
}) {
  const [picker, setPicker] = useState<CommandPicker | null>(null);
  const models = useMemo(() => allModels(opts), [opts]);

  const applyModel = (key: string) => {
    setPick(key);
    if (!key) notify('success', t.assistant.commands.modelReset);
    else notify('success', t.assistant.commands.modelSwitched(key.split(MODEL_SEP)[1] ?? ''));
  };

  const applyEffort = (v: string) => {
    setEffort(v);
    if (!v) notify('success', t.assistant.commands.thinkReset);
    else notify('success', t.assistant.commands.thinkSwitched(t.assistant.effort[v as AiEffort] ?? v));
  };

  const runCommand = (cmd: SlashCommand) => {
    if (cmd.name === 'model') {
      if (!cmd.arg) {
        setPicker({ kind: 'model', query: '' });
        return;
      }
      if (isDefaultArg(cmd.arg)) {
        applyModel('');
        return;
      }
      const hits = matchModels(cmd.arg, models);
      if (hits.length === 1) applyModel(`${hits[0].channelId}${MODEL_SEP}${hits[0].model}`);
      else if (hits.length > 1) setPicker({ kind: 'model', query: cmd.arg });
      else notify('error', t.assistant.commands.modelNoMatch(cmd.arg));
      return;
    }
    if (!cmd.arg) {
      setPicker({ kind: 'think', query: '' });
      return;
    }
    if (isDefaultArg(cmd.arg)) {
      applyEffort('');
      return;
    }
    const level = parseEffortArg(cmd.arg);
    if (level && EFFORTS_BY_PROVIDER[provider].includes(level)) applyEffort(level);
    else notify('error', t.assistant.commands.thinkNoMatch(cmd.arg));
  };

  const modelItems: ChoiceItem[] = [
    { key: '', label: t.assistant.commands.modelDefault(opts?.default.model ?? ''), active: !modelValue },
    ...models.map((m) => {
      const key = `${m.channelId}${MODEL_SEP}${m.model}`;
      return { key, label: m.model, desc: m.channelName, active: key === modelValue };
    }),
  ];
  const effortItems: ChoiceItem[] = [
    { key: '', label: t.assistant.commands.thinkDefault, active: !effortValue },
    ...EFFORTS_BY_PROVIDER[provider].map((v) => ({ key: v, label: t.assistant.effort[v], active: v === effortValue })),
  ];

  return { picker, setPicker, models, modelItems, effortItems, applyModel, applyEffort, runCommand };
}
