import { getLoginPasswordRequirements } from '../../imports/api/loginPassword.js';

export function LoginPasswordFeedback({ password = '', id }) {
  return <ul className="list-unstyled small mt-2 mb-0" id={id} aria-live="polite" aria-atomic="true">
    {getLoginPasswordRequirements(password).map(requirement => <li key={requirement.id} className={password ? requirement.valid ? 'text-success' : 'text-danger' : 'text-secondary'}>
      <span aria-hidden="true">{requirement.valid ? '✓' : '○'} </span>
      {requirement.label}<span className="visually-hidden">{requirement.valid ? ': requisito soddisfatto' : ': requisito da soddisfare'}</span>
    </li>)}
  </ul>;
}
