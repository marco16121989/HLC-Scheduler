import { useEffect, useState } from 'react';

export function PasswordInput({ className = 'form-control', type: _type, value, disabled, ...props }) {
  const [visible, setVisible] = useState(false);
  const shown = visible && !disabled;

  useEffect(() => {
    if (!value || disabled) setVisible(false);
  }, [value, disabled]);

  const label = shown ? 'Nascondi password' : 'Mostra password';
  return <span className="password-field">
    <input {...props} className={`${className} password-field-input`} type={shown ? 'text' : 'password'} value={value} disabled={disabled} spellCheck={false} autoCorrect="off" />
    <button className="password-field-toggle" type="button" disabled={disabled} aria-label={label} title={label} aria-controls={props.id} aria-pressed={shown}
      onMouseDown={event => event.preventDefault()}
      onClick={event => { event.preventDefault(); event.stopPropagation(); setVisible(current => !current); }}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
        {shown && <path d="m3 3 18 18" />}
      </svg>
    </button>
  </span>;
}
