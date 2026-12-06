import Arrow from '../components/Arrow';
import AppLink from '../components/AppLink';

const ENDPOINTS = [
  { method: 'GET', path: '/tree', desc: 'The whole agent tree: nodes, roles, limits, status, topics.' },
  { method: 'POST', path: '/stacks', desc: 'Spawn a team from a stack (JSON or YAML body). Returns the team lead’s ENS name.' },
  { method: 'POST', path: '/teams/:label/prune', desc: 'Prune a team: allowance to zero, funds swept, hook access removed, subnames deleted.' },
  { method: 'POST', path: '/epoch', desc: 'Run one epoch: score, reallocate, cull, breed.' },
  { method: 'GET', path: '/agents/:name/log', desc: 'An agent’s decision and action log, read from its Hedera topic.' },
  { method: 'GET', path: '/agents/:name.json', desc: 'The agent’s registration file, the one its ENS endpoint record points at.' },
];

const MCP_TOOLS = ['spawn_team', 'prune_team', 'run_epoch', 'get_tree', 'get_agent_log'];

export default function ApiDocs() {
  return (
    <div className="page">
      <header className="page-hero">
        <div className="container page-hero__inner">
          <h1>API and MCP</h1>
          <p>
            Everything the dashboard does is an API call. Spawn teams from your own app, or let another agent do it
            through MCP.
          </p>
        </div>
      </header>

      <section className="sect">
        <div className="container api">
          <div className="api__col">
            <header className="sect__head">
              <h2>REST endpoints</h2>
              <p>
                Base URL is your engine’s host. <span className="mono">https://&lt;your-engine-host&gt;</span> is a
                placeholder until the engine is deployed.
              </p>
            </header>
            <div className="table-wrap panel">
              <table className="table">
                <thead>
                  <tr>
                    <th>Method</th>
                    <th>Path</th>
                    <th>Does</th>
                  </tr>
                </thead>
                <tbody>
                  {ENDPOINTS.map((e) => (
                    <tr key={e.method + e.path}>
                      <td>
                        <span className={`method method--${e.method.toLowerCase()}`}>{e.method}</span>
                      </td>
                      <td className="mono">{e.path}</td>
                      <td>{e.desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="api__col">
            <div>
              <div className="code__bar">
                <span>Spawn a team</span>
                <button type="button" className="code__copy">
                  Copy
                </button>
              </div>
              <pre className="code" tabIndex={0}>
                <code>
                  <span className="c-k">curl</span> -X POST https://&lt;your-engine-host&gt;/stacks \{'\n'}
                  {'  '}-H <span className="c-s">"Content-Type: application/yaml"</span> \{'\n'}
                  {'  '}--data-binary @stack.yaml{'\n'}
                  {'\n'}
                  <span className="c-m"># 201</span>
                  {'\n'}
                  {'{'} <span className="c-k">"team"</span>: <span className="c-s">"newsdesk.you.hatchery.eth"</span> {'}'}
                </code>
              </pre>
            </div>
            <div>
              <div className="code__bar">
                <span>Bad stack, refused before any transaction</span>
                <button type="button" className="code__copy">
                  Copy
                </button>
              </div>
              <pre className="code" tabIndex={0}>
                <code>
                  <span className="c-m"># 400</span>
                  {'\n'}
                  {'{'} <span className="c-k">"error"</span>: <span className="c-s">"team: label must match [a-z0-9-]{'{1,32}'}"</span> {'}'}
                </code>
              </pre>
            </div>
          </div>
        </div>
      </section>

      <section className="sect sect--chains">
        <div className="container split">
          <header className="sect__head">
            <h2>MCP server</h2>
            <p>
              The same operations as MCP tools, so an assistant can spawn and manage teams for you. Planned: it ships
              after the REST API.
            </p>
          </header>
          <ul className="mcp">
            {MCP_TOOLS.map((t) => (
              <li key={t} className="mono">
                {t}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="sect">
        <div className="container split">
          <header className="sect__head">
            <h2>Keys and limits</h2>
            <p>
              Create an API key in Settings. Keys can spawn and prune teams under your root name only. They cannot
              change the engine’s Hedera operator or move budget outside your tree.
            </p>
          </header>
          <div className="split__cta">
            <AppLink to="/app/settings" className="btn">
              Open settings <Arrow />
            </AppLink>
            <AppLink to="/app" className="btn btn--ghost">
              Open the dashboard
            </AppLink>
          </div>
        </div>
      </section>
    </div>
  );
}
