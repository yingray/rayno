import { useNavigate } from 'react-router-dom';
import { Button } from '../components/ui';
import { useDemo } from '../data/store';
import { loadingExampleIds } from '../data/loadingSessionsDemo';
import { isSessionLoading } from '../data/sessionList';
import { useText } from '../i18n';
import styles from './chat.module.css';

export function DemoLoadingSessions() {
  const { sessions, dispatch } = useDemo((store) => ({ sessions: store.state.sessions, dispatch: store.dispatch }));
  const navigate = useNavigate();
  const t = useText();
  const loadingSessions = sessions.filter((session) => !session.isSideChat && isSessionLoading(session));
  const examplesLoading = loadingExampleIds.every((id) =>
    sessions.some((session) => session.id === id && isSessionLoading(session)),
  );

  function startExamples() {
    const now = Date.now();
    for (const id of loadingExampleIds) {
      const target = sessions.find((session) => session.id === id);
      if (!target) continue;
      dispatch({ type: 'demoActivity', id, now, status: 'running', messages: target.messages });
    }
  }

  function finishAll() {
    const now = Date.now();
    for (const session of loadingSessions) {
      dispatch({ type: 'demoActivity', id: session.id, now, status: 'idle', messages: session.messages });
    }
  }

  return (
    <section className={styles.activityDemo} aria-label={t('Loading sessions demo controls')}>
      <span>{t('Simulated loading state · {count} loading', { count: String(loadingSessions.length) })}</span>
      <div>
        <Button onClick={startExamples} disabled={examplesLoading}>{t('Start loading examples')}</Button>
        <Button onClick={finishAll} disabled={!loadingSessions.length}>{t('Finish all loading')}</Button>
        <Button variant="ghost" onClick={() => navigate('/sessions?demo=1')}>{t('Open session list')}</Button>
      </div>
    </section>
  );
}
