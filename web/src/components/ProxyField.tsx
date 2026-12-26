import { Flex, Form, Select } from 'antd';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useProxyGroups, useProxyOptions } from '../hooks/data';
import { tip } from '../lib/form';
import { t, useLocale } from '../i18n';

/** 表单里的「代理选择」：不选表示直连，后面跟着去管理代理的入口；withGroups 时账号可改选代理组 */
export function ProxyField({ help, withGroups }: { help: ReactNode; withGroups?: boolean }) {
  const options = useProxyOptions();
  const groups = useProxyGroups(Boolean(withGroups));
  const form = Form.useFormInstance();
  const zh = useLocale() === 'zh-CN';
  const groupOptions = (groups.data?.groups ?? []).map((g) => ({
    value: g.id,
    label: `${g.name}（${g.nodeCount} 节点 · 自动选）`,
  }));

  return (
    <Form.Item label={t.accounts.proxy} tooltip={tip(help)}>
      <Flex gap={12} align="center" wrap>
        {withGroups && (
          <Form.Item name="proxyGroupId" noStyle normalize={(v?: number | null) => v ?? null}>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={zh ? '代理组（自动选节点）' : 'Proxy group (auto)'}
              options={groupOptions}
              style={{ minWidth: 0, flex: 1 }}
              onChange={(v) => {
                if (v) form.setFieldValue('proxyId', null);
              }}
            />
          </Form.Item>
        )}
        {/* 清空时传 null，表示改回直连 */}
        <Form.Item name="proxyId" noStyle normalize={(v?: number | null) => v ?? null}>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={withGroups ? (zh ? '固定节点（选了代理组可留空）' : 'Fixed node (optional)') : t.accounts.direct}
            options={options}
            style={{ minWidth: 0, flex: 1 }}
            onChange={(v) => {
              if (v && withGroups) form.setFieldValue('proxyGroupId', null);
            }}
          />
        </Form.Item>
        <Link to="/settings/proxies" style={{ flex: 'none' }}>
          {t.accounts.manageProxies}
        </Link>
      </Flex>
    </Form.Item>
  );
}
