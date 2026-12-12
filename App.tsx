import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { WorkspaceLayout } from './components/layout/WorkspaceLayout';
import { ErrorBoundary, SkeletonRows } from './components/ui/DesignSystem';
import { AppProvider, useApp } from './context/AppContext';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { ArchitectureDemoPage } from './pages/ArchitectureDemoPage';
import { AuthPage } from './pages/AuthPage';
import { DashboardPage } from './pages/DashboardPage';
import { GroceriesPage } from './pages/GroceriesPage';
import { LandingPage } from './pages/LandingPage';
import { MealPlannerPage } from './pages/MealPlannerPage';
import { RecipeDetailPage } from './pages/RecipeDetailPage';
import { RecipeStudioPage } from './pages/RecipeStudioPage';
import { SavedRecipesPage } from './pages/SavedRecipesPage';
import { ShoppingListPage } from './pages/ShoppingListPage';
import { WastePreventionPage } from './pages/WastePreventionPage';

function ProtectedWorkspaceGuard({ children }: { children: React.ReactNode }) {
  const { authReady, user, isDemoMode } = useApp();

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8F9F6] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-[#E4E8E0] rounded-xl p-6 space-y-3">
          <p className="font-display font-semibold text-[#14532D]">Connecting Cart-to-Kitchen AI...</p>
          <SkeletonRows count={3} />
        </div>
      </div>
    );
  }

  const hasVerifiedSession = Boolean(user && user.emailVerified);
  if (!hasVerifiedSession && !isDemoMode) {
    return <Navigate to="/auth" replace />;
  }

  return <>{children}</>;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/auth" element={<AuthPage />} />
            <Route
              path="/app"
              element={
                <ProtectedWorkspaceGuard>
                  <WorkspaceLayout />
                </ProtectedWorkspaceGuard>
              }
            >
              <Route index element={<DashboardPage />} />
              <Route path="groceries" element={<GroceriesPage />} />
              <Route path="recipes" element={<RecipeStudioPage />} />
              <Route path="recipes/:id" element={<RecipeDetailPage />} />
              <Route path="saved" element={<SavedRecipesPage />} />
              <Route path="meal-planner" element={<MealPlannerPage />} />
              <Route path="shopping-list" element={<ShoppingListPage />} />
              <Route path="waste-prevention" element={<WastePreventionPage />} />
              <Route path="analytics" element={<AnalyticsPage />} />
              <Route path="architecture" element={<ArchitectureDemoPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AppProvider>
    </ErrorBoundary>
  );
}
