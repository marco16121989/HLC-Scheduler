import { AdminLoginMessages } from './AdminLoginMessages.js';

export function AdminCommunicationsPage({ mode, messages = [], users = [] }) {
  const feedback = mode === 'feedback';
  return <div className="app-content admin-dashboard">
    <header className="admin-dashboard-header"><div><span className="admin-eyebrow">Comunicazioni Admin</span><h1>{feedback ? 'Feedback' : 'Messaggi'}</h1><p>{feedback ? 'Crea domande con opzioni di risposta e consulta i risultati.' : 'Pubblica le comunicazioni all’avvio e consulta il registro delle letture.'}</p></div></header>
    <AdminLoginMessages mode={feedback ? 'feedback' : 'messages'} messages={messages} users={users} />
  </div>;
}
