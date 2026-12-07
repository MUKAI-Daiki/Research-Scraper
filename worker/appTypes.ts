export type UserRole = 'admin' | 'user';

export interface AuthUser {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string;
  role: UserRole;
}

export interface AppVariables {
  user: AuthUser | null;
  sessionTokenHash: string | null;
}

export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};
