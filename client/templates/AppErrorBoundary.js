import { Component } from 'react';
import './AppErrorBoundary.css';

export class AppErrorBoundary extends Component {
  state={failed:false,code:''};
  static getDerivedStateFromError(error) {
    // Display only fixed diagnostic codes: errors can contain patient information.
    return {failed:true,code:error?.name==='SecurityError'?'HLC-AVVIO-01':'HLC-AVVIO-02'};
  }
  render() {
    if(!this.state.failed)return this.props.children;
    if(this.props.optional)return null;
    return <main className="hlc-startup-page"><section className="hlc-startup-card" role="alert">
      <img src="/images/hlc-scheduler-logo-horizontal-2.0-transparent.png" alt="HLC Scheduler 2.0" />
      <h1>Impossibile aprire il gestionale</h1>
      <p>Si è verificato un problema durante il caricamento della pagina.</p>
      <p>Prova a ricaricare. Se il problema continua, comunica all’assistenza il codice qui sotto e il browser utilizzato.</p>
      <strong className="hlc-startup-code">{this.state.code}</strong>
      <button type="button" className="btn btn-primary" onClick={()=>globalThis.location.reload()}>Ricarica pagina</button>
    </section></main>;
  }
}
