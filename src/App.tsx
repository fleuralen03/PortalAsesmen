import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import ParticipantLoginPage from './pages/ParticipantLoginPage.tsx';
import QuizPage from './pages/QuizPage.tsx';
import AdminLoginPage from './pages/AdminLoginPage.tsx';
import AdminDashboardPage from './pages/AdminDashboardPage.tsx';

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<ParticipantLoginPage />} />
        <Route path="/quiz" element={<QuizPage />} />
        <Route path="/admin/login" element={<AdminLoginPage />} />
        <Route path="/admin" element={<AdminDashboardPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
