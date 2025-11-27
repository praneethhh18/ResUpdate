
'use client';

import { AuthProvider } from "@/components/app/auth-provider";
import { FirebaseProvider } from "@/firebase";
import React from "react";

interface AppProviderProps {
    children: React.ReactNode;
}

export function AppProvider({ children }: AppProviderProps) {
    return (
        <FirebaseProvider>
            <AuthProvider>
                {children}
            </AuthProvider>
        </FirebaseProvider>
    );
}
