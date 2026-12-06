import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import PublicLayout from './components/PublicLayout';
import AppLayout from './components/AppLayout';
import Landing from './pages/Landing';
import HowItWorks from './pages/HowItWorks';
import Templates from './pages/Templates';
import ApiDocs from './pages/ApiDocs';
import SignIn from './pages/SignIn';
import NotFound from './pages/NotFound';
import Overview from './pages/app/Overview';
import Teams from './pages/app/Teams';
import Tree from './pages/app/Tree';
import Risk from './pages/app/Risk';
import Proofs from './pages/app/Proofs';
import TeamDetail from './pages/app/TeamDetail';
import AgentProfile from './pages/app/AgentProfile';
import Activity from './pages/app/Activity';
import Interventions from './pages/app/Interventions';
import Builder from './pages/app/Builder';
import Settings from './pages/app/Settings';
import Search from './pages/app/Search';

const TITLES: Record<string, string> = {
  '/': "Hatchery: agent teams with a budget they can't break",
  '/how-it-works': 'How Hatchery works',
  '/templates': 'Templates',
  '/api': 'API and MCP',
  '/signin': 'Sign in',
  '/app': 'Overview',
  '/app/teams': 'Teams',
  '/app/tree': 'Agent tree',
  '/app/search': 'ENS search',
  '/app/risk': 'Risk',
  '/app/proofs': 'Proofs',
  '/app/activity': 'Activity',
  '/app/interventions': 'Interventions',
  '/app/builder': 'Builder',
  '/app/settings': 'Settings',
};

function RouteEffects() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
    const t = TITLES[pathname] ?? (pathname.startsWith('/app/teams/') ? 'Team' : pathname.startsWith('/app/agents/') ? 'Agent' : 'Not found');
    document.title = pathname === '/' ? t : `${t} · Hatchery`;
  }, [pathname]);
  return null;
}

export default function App() {
  return (
    <>
      <RouteEffects />
      <Routes>
        <Route element={<PublicLayout />}>
          <Route index element={<Landing />} />
          <Route path="how-it-works" element={<HowItWorks />} />
          <Route path="templates" element={<Templates />} />
          <Route path="api" element={<ApiDocs />} />
          <Route path="signin" element={<SignIn />} />
          <Route path="connect" element={<Navigate to="/signin" replace />} />
        </Route>
        <Route path="app" element={<AppLayout />}>
          <Route index element={<Overview />} />
          <Route path="teams" element={<Teams />} />
          <Route path="tree" element={<Tree />} />
          <Route path="search" element={<Search />} />
          <Route path="risk" element={<Risk />} />
          <Route path="proofs" element={<Proofs />} />
          <Route path="teams/:label" element={<TeamDetail />} />
          <Route path="agents/:name" element={<AgentProfile />} />
          <Route path="activity" element={<Activity />} />
          <Route path="interventions" element={<Interventions />} />
          <Route path="builder" element={<Builder />} />
          <Route path="settings" element={<Settings />} />
        </Route>
        <Route element={<PublicLayout />}>
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </>
  );
}
