import { Link } from 'react-router-dom';
import Arrow from '../components/Arrow';

export default function NotFound() {
  return (
    <div className="page page--center">
      <div className="container notfound">
        <span className="tag">404</span>
        <h1>Tank not found</h1>
        <p>That address is not on the floor plan. It may have been pruned.</p>
        <div className="close__actions">
          <Link to="/" className="btn">
            Back to the hatchery <Arrow />
          </Link>
          <Link to="/app" className="btn btn--ghost">
            Open the dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
