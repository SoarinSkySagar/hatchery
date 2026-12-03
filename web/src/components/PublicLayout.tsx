import { Outlet } from 'react-router-dom';
import Nav from './Nav';
import Footer from './Footer';

export default function PublicLayout() {
  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <Nav />
      <main id="main">
        <Outlet />
      </main>
      <Footer />
    </>
  );
}
