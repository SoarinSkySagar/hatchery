import type { ComponentProps } from 'react';
import { Link } from 'react-router-dom';
import { useSession } from '../data/session';

/** A link into the dashboard from a public page: it goes to /signin until the visitor is signed in with a username. */
export default function AppLink({ to, ...rest }: Omit<ComponentProps<typeof Link>, 'to'> & { to: string }) {
  const { session } = useSession();
  return <Link to={session?.username ? to : '/signin'} {...rest} />;
}
