import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import api from '../services/api';

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  // Read saved token & user from per-tab sessionStorage so multi-tab sessions don't overwrite each other
  const [token, setToken] = useState(() => sessionStorage.getItem('trustnear_token') || null);
  const [user, setUser] = useState(() => {
    try {
      const savedUser = sessionStorage.getItem('trustnear_user');
      return savedUser ? JSON.parse(savedUser) : null;
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(true);
  const skipNextVerifyRef = useRef(false);

  useEffect(() => {
    const fetchCurrentUser = async () => {
      if (skipNextVerifyRef.current) {
        skipNextVerifyRef.current = false;
        setLoading(false);
        return;
      }
      const storedToken = sessionStorage.getItem('trustnear_token');
      if (!storedToken) {
        setLoading(false);
        return;
      }
      try {
        const response = await api.get('/auth/me');
        if (response.data?.success && response.data.user) {
          setUser(response.data.user);
          sessionStorage.setItem('trustnear_user', JSON.stringify(response.data.user));
        }
      } catch (err) {
        console.error('Failed to verify token:', err);
        // Only log out if the backend rejects with 401 Unauthorized
        if (err.response?.status === 401) {
          logout();
        }
      } finally {
        setLoading(false);
      }
    };

    fetchCurrentUser();
  }, [token]);

  const persistSession = (newToken, newUser) => {
    skipNextVerifyRef.current = true;
    sessionStorage.setItem('trustnear_token', newToken);
    sessionStorage.setItem('trustnear_user', JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
    setLoading(false);
  };

  const login = async (email, password) => {
    const response = await api.post('/auth/login', { email, password });
    if (response.data?.success) {
      const { token: newToken, user: newUser } = response.data;
      persistSession(newToken, newUser);
      return { success: true, user: newUser };
    }
    return { success: false, message: response.data?.message || 'Login failed.' };
  };

  const register = async (registrationData) => {
    const response = await api.post('/auth/register', registrationData);
    if (response.data?.success) {
      const { token: newToken, user: newUser } = response.data;
      persistSession(newToken, newUser);
      return { success: true, user: newUser };
    }
    return { success: false, message: response.data?.message || 'Registration failed.' };
  };

  const logout = () => {
    sessionStorage.removeItem('trustnear_token');
    sessionStorage.removeItem('trustnear_user');
    setToken(null);
    setUser(null);
  };

  // Explicitly export boolean isAuthenticated
  const isAuthenticated = Boolean(user);

  return (
    <AuthContext.Provider value={{ user, token, loading, login, register, logout, persistSession, isAuthenticated }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);