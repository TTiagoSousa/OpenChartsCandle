import { Navigate, Route, Routes } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from './Contexts/Auth_Context';
import Navigation from './Containers/Navigation/Navigation';
import Login_Page from './Pages/Login_Page/Login_Page';
import Status_Page from './Pages/Status_Page/Status_Page';
import Providers_Page from './Pages/Providers_Page/Providers_Page';
import Users_Page from './Pages/Users_Page/Users_Page';
import User_Data_Page from './Pages/User_Data_Page/User_Data_Page';
import Devices_Page from './Pages/Devices_Page/Devices_Page';
import Versions_Page from './Pages/Versions_Page/Versions_Page';
import './App.scss';

const App = () => {
  const { t } = useTranslation();
  const { user, isLoading } = useAuth();

  if (isLoading) return <div className="boot muted">{t('app.loading')}</div>;
  if (!user) return <Login_Page />;

  return (
    <div className="shell">
      <Navigation />
      <main className="content">
        <Routes>
          <Route path="/status" element={<Status_Page />} />
          <Route path="/providers" element={<Providers_Page />} />
          <Route path="/users" element={<Users_Page />} />
          <Route path="/users/:id" element={<User_Data_Page />} />
          <Route path="/devices" element={<Devices_Page />} />
          <Route path="/versions" element={<Versions_Page />} />
          <Route path="*" element={<Navigate to="/status" replace />} />
        </Routes>
      </main>
    </div>
  );
};

export default App;
