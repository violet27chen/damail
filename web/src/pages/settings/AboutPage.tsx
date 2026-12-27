import { ApiOutlined, MailFilled, RobotOutlined, SafetyOutlined, SyncOutlined } from '@ant-design/icons';
import { Flex, Tag } from 'antd';
import { Link } from 'react-router';
import { SettingsPage } from '../../components/SettingsPage';
import { useNewRelease } from '../../hooks/updates';
import { t } from '../../i18n';
import { APP_VERSION } from '../../lib/about';

const FEATURE_ICONS = [<SyncOutlined key="sync" />, <RobotOutlined key="ai" />, <ApiOutlined key="api" />, <SafetyOutlined key="safe" />];

const STACK = ['Hono', 'PostgreSQL', 'Drizzle ORM', 'React', 'Ant Design', 'TanStack Query', 'Tiptap', 'MCP'];

/** 设置 · 关于：项目介绍与版本（内网私有部署，不展示上游仓库/作者外链） */
export function AboutPage() {
  const newRelease = useNewRelease();

  return (
    <SettingsPage title={t.about.title} description={t.about.description}>
      <div className="about-page">
        <section className="about-hero">
          <span className="app-logo about-logo" aria-hidden>
            <MailFilled />
          </span>
          <div className="about-hero-text">
            <Flex align="center" gap={8} wrap>
              <span className="about-name">星云邮箱平台</span>
              <Tag style={{ marginInlineEnd: 0 }}>{t.about.version(APP_VERSION)}</Tag>
              {newRelease && (
                <Link to="/settings/changelog">
                  <Tag color="error" style={{ marginInlineEnd: 0 }}>
                    {t.about.newVersionTag(newRelease.tag)}
                  </Tag>
                </Link>
              )}
              <Link to="/settings/changelog" style={{ fontSize: 13 }}>
                {t.about.viewChangelog}
              </Link>
            </Flex>
            <p className="about-tagline">{t.about.tagline}</p>
          </div>
        </section>

        <h3 className="about-section-title">{t.about.featuresTitle}</h3>
        <div className="about-features">
          {t.about.features.map((f, i) => (
            <div key={f.title} className="about-feature">
              <span className="about-feature-icon">{FEATURE_ICONS[i]}</span>
              <div style={{ minWidth: 0 }}>
                <div className="pref-title">{f.title}</div>
                <div className="pref-desc">{f.desc}</div>
              </div>
            </div>
          ))}
        </div>

        <h3 className="about-section-title">{t.about.stackTitle}</h3>
        <Flex gap={6} wrap>
          {STACK.map((s) => (
            <Tag key={s} style={{ marginInlineEnd: 0 }}>
              {s}
            </Tag>
          ))}
        </Flex>
        <p className="about-foot">{t.about.thanks}</p>
      </div>
    </SettingsPage>
  );
}
