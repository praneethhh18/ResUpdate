'use client';

import React, { createContext, useContext, useMemo, useState } from 'react';

type AppUser = {
  uid: string;
  displayName: string;
  photoURL?: string;
  email?: string;
};

type AuthContextValue = {
  user: AppUser;
  isUserLoading: boolean;
  userError: Error | null;
  signOut: () => Promise<void>;
};

const DEFAULT_USER: AppUser = {
  uid: 'guest-user',
  displayName: 'Guest Chef',
  photoURL: 'https://api.dicebear.com/7.x/identicon/png?seed=guest-chef',
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user] = useState<AppUser>(DEFAULT_USER);

  const value = useMemo((): AuthContextValue => ({
    user,
    isUserLoading: false,
    userError: null,
    signOut: async () => {
      // No-op placeholder to satisfy existing UI handlers.
      return Promise.resolve();
    },
  }), [user]);

  return React.createElement(AuthContext.Provider, { value }, children);
}

export function useUser() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useUser must be used within a FirebaseProvider');
  }
  return {
    user: context.user,
    isUserLoading: context.isUserLoading,
    userError: context.userError,
  };
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within a FirebaseProvider');
  }
  return {
    signOut: context.signOut,
  };
}
