'use client';

import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Home, Sparkles, Brain, Workflow } from 'lucide-react';

const NAV_ITEMS = [
  { key: 'home' as const, label: 'Home', href: '/', Icon: Home },
  { key: 'explore' as const, label: 'Explore AI', href: '/explore', Icon: Sparkles },
  { key: 'smart' as const, label: 'Smart Chef', href: '/smart', Icon: Brain },
  { key: 'langchain' as const, label: 'LangChain Lab', href: '/langchain', Icon: Workflow },
];

export type FeatureNavKey = typeof NAV_ITEMS[number]['key'];

interface FeatureNavProps {
  active: FeatureNavKey;
}

export function FeatureNav({ active }: FeatureNavProps) {
  return (
    <nav className="flex flex-wrap items-center justify-end gap-2">
      {NAV_ITEMS.map(({ key, label, href, Icon }) => (
        <Link
          key={key}
          href={href}
          className={cn(
            buttonVariants({ variant: key === active ? 'secondary' : 'ghost', size: 'sm' }),
            'inline-flex items-center gap-2'
          )}
        >
          <Icon className="w-4 h-4" />
          {label}
        </Link>
      ))}
    </nav>
  );
}
