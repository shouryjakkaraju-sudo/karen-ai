import { getApps, initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

// Each variable must be written out in full so Next.js can inline it.
const config = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  databaseURL: process.env.NEXT_PUBLIC_FIREBASE_DATABASE_URL,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

export const DEVICE_ID = process.env.NEXT_PUBLIC_DEVICE_ID || "karen-01";
export const hasDatabase = Boolean(config.apiKey && config.databaseURL && config.projectId);
export const hasAccounts = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId);

const app = () => getApps()[0] ?? initializeApp(config);
export const auth = () => getAuth(app());
export const firestore = () => getFirestore(app());
