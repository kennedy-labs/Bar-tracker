import React, { useState } from 'react';
import { User, Role } from '../../types';
import { store } from '../../services/store';
import { useBackHandler } from '../../services/navigationHistory';
import {
  Users,
  UserPlus,
  Trash2,
  Edit2,
  X,
  AlertCircle,
  ShieldCheck,
} from 'lucide-react';

interface StaffManagerProps {
  currentUser: User;
}

export const StaffManager: React.FC<StaffManagerProps> = ({ currentUser }) => {
  const currentBizId = currentUser.businessId || store.getCurrentBusinessId();
  const allBizUsers = store.getUsers().filter((u) => !u.businessId || u.businessId === currentBizId);
  const ownerUser = allBizUsers.find((u) => u.role === 'OWNER') || (currentUser.role === 'OWNER' ? currentUser : undefined);
  const attendants = allBizUsers.filter((u) => u.role !== 'OWNER');

  const [showAddModal, setShowAddModal] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);

  // Phone back-button integration: close staff modals on phone back
  useBackHandler(showAddModal, () => setShowAddModal(false), 'staff-add-modal');
  useBackHandler(Boolean(editingUser), () => setEditingUser(null), 'staff-edit-modal');

  // New User Form State
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('WORKER');
  const [pinCode, setPinCode] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);

  // Edit State
  const [editName, setEditName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editPin, setEditPin] = useState('');
  const [editRole, setEditRole] = useState<Role>('WORKER');

  const handleOpenAdd = () => {
    setName('');
    setUsername('');
    setRole('WORKER');
    setPinCode('');
    setPassword('');
    setFormError(null);
    setShowAddModal(true);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const effectivePass = password.trim() || pinCode.trim();

    if (!name.trim() || !username.trim() || !effectivePass) {
      setFormError('Please fill in full name, username, and password.');
      return;
    }

    if (effectivePass.length < 4) {
      setFormError('Password must be at least 4 characters.');
      return;
    }

    try {
      const newUser = await store.addUser({
        name: name.trim(),
        username: username.trim().toLowerCase(),
        role,
        pinCode: effectivePass,
        password: effectivePass,
        businessId: currentBizId,
      });

      setShowAddModal(false);
      setSuccessToast(`Staff account for ${newUser.name} created successfully.`);
      setTimeout(() => setSuccessToast(null), 5000);
    } catch (err: any) {
      setFormError(err.message || 'Failed to create staff member.');
    }
  };

  const handleStartEdit = (user: User) => {
    setEditingUser(user);
    setEditName(user.name);
    setEditUsername(user.username);
    setEditPin(user.plainPassword || '');
    setEditRole(user.role);
    setFormError(null);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;

    try {
      const updates: Partial<User> = {
        name: editName.trim(),
        username: editUsername.trim().toLowerCase(),
        role: editRole,
      };
      if (editPin.trim()) {
        updates.pinCode = editPin.trim();
        updates.password = editPin.trim();
      }
      await store.updateUser(editingUser.id, updates);

      setEditingUser(null);
      setSuccessToast(`Account details for ${editName} updated successfully.`);
      setTimeout(() => setSuccessToast(null), 5000);
    } catch (err: any) {
      setFormError(err.message || 'Failed to update staff member.');
    }
  };

  const handleDeleteUser = (user: User) => {
    if (!confirm(`Are you sure you want to revoke access for ${user.name}?`)) return;

    try {
      store.deleteUser(user.id);
      setSuccessToast(`Access revoked for ${user.name}.`);
      setTimeout(() => setSuccessToast(null), 5000);
    } catch (err: any) {
      alert(err.message || 'Failed to remove user.');
    }
  };

  return (
    <div className="space-y-4 max-w-2xl mx-auto">
      {/* Toast Alert */}
      {successToast && (
        <div className="p-3 rounded-xl bg-emerald-950/80 border border-emerald-500 text-emerald-200 text-xs flex items-center justify-between shadow-xl animate-in fade-in">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="font-medium">{successToast}</span>
          </div>
          <button onClick={() => setSuccessToast(null)} className="p-1 hover:text-white">
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Staff Management - Subtle Header */}
      <div className="p-4 rounded-2xl bg-surface border border-line shadow-sm">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs font-bold text-content">
            <Users className="w-4 h-4 text-emerald-400" />
            <span>Staff Attendants</span>
          </div>

          <button
            onClick={handleOpenAdd}
            className="min-h-[42px] py-2 px-3.5 rounded-xl bg-brand hover:bg-brand-strong text-brand-ink font-bold text-xs flex items-center justify-center gap-1.5 transition-all active:scale-95 cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Add Attendant</span>
          </button>
        </div>

        {/* Staff Table */}
        <div className="mt-3 overflow-hidden border border-line-soft rounded-xl bg-ink-soft">
          <table className="w-full text-xs text-left">
            <tbody className="divide-y divide-line-soft">
              {/* Owner Row at Top */}
              {ownerUser && (
                <tr className="bg-ink-soft">
                  <td className="p-3 font-medium text-content">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="text-sm font-semibold text-white">{ownerUser.name}</div>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-800">
                          Owner
                        </span>
                      </div>
                      <div className="font-mono text-xs text-content">
                        {ownerUser.plainPassword || '••••'}
                      </div>
                    </div>
                  </td>
                  <td className="p-3 text-right"></td>
                </tr>
              )}

              {/* Attendants List */}
              {attendants.length === 0 ? (
                <tr>
                  <td colSpan={2} className="p-8 text-center text-faint italic text-[11px]">
                    No attendants registered yet.
                  </td>
                </tr>
              ) : (
                attendants.map((user) => (
                  <tr key={user.id} className="hover:bg-ink-soft transition-colors">
                    <td className="p-3 font-medium text-content">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-semibold">{user.name}</div>
                        <div className="font-mono text-xs text-content">
                          {user.plainPassword || '••••'}
                        </div>
                      </div>
                    </td>
                    <td className="p-2 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={() => handleStartEdit(user)}
                          className="min-w-[40px] min-h-[40px] flex items-center justify-center text-muted hover:text-white rounded-xl hover:bg-surface-2 transition-colors cursor-pointer"
                          title="Edit"
                          aria-label={`Edit ${user.name}`}
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDeleteUser(user)}
                          className="min-w-[40px] min-h-[40px] flex items-center justify-center text-muted hover:text-red-400 rounded-xl hover:bg-red-950/30 transition-colors cursor-pointer"
                          title="Remove"
                          aria-label={`Remove ${user.name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Staff Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-surface border border-line rounded-3xl p-6 max-w-md w-full space-y-4 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between pb-3 border-b border-line">
              <div className="flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-emerald-400" />
                <h3 className="text-sm font-bold text-white">Create Staff Account</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-muted hover:text-white hover:bg-surface-2 cursor-pointer"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-xl bg-red-950/40 border border-red-800 text-xs text-red-200 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleAddSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block text-content font-semibold mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full bg-ink-soft border border-line-strong rounded-xl px-3 py-2 text-white text-sm focus:outline-none focus:border-brand"
                />
              </div>

              <div>
                <label className="block text-content font-semibold mb-1">Username (Login ID)</label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                  className="w-full bg-ink-soft border border-line-strong rounded-xl px-3 py-2 text-white font-mono text-sm focus:outline-none focus:border-brand"
                />
                <span className="text-[10px] text-faint">Lowercase letters and numbers only</span>
              </div>

              <div>
                <label className="block text-content font-semibold mb-1">Password</label>
                <input
                  type="text"
                  required
                  value={pinCode}
                  onChange={(e) => setPinCode(e.target.value)}
                  className="w-full bg-ink-soft border border-line-strong rounded-xl px-3 py-2 text-white font-mono text-sm focus:outline-none focus:border-brand"
                />
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  className="w-full py-3 rounded-xl bg-brand hover:bg-brand-strong text-brand-ink font-bold text-xs tracking-wide shadow-lg shadow-emerald-950/40 cursor-pointer"
                >
                  Create Staff Account
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Staff Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-surface border border-line rounded-3xl p-6 max-w-md w-full space-y-4 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between pb-3 border-b border-line">
              <h3 className="text-sm font-bold text-white">Edit Staff Credentials</h3>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-muted hover:text-white hover:bg-surface-2 cursor-pointer"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-xl bg-red-950/40 border border-red-800 text-xs text-red-200 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleEditSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block text-content font-semibold mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full bg-ink-soft border border-line-strong rounded-xl px-3 py-2 text-white text-sm focus:outline-none focus:border-brand"
                />
              </div>

              <div>
                <label className="block text-content font-semibold mb-1">Password</label>
                <input
                  type="text"
                  required
                  value={editPin}
                  onChange={(e) => setEditPin(e.target.value)}
                  className="w-full bg-ink-soft border border-line-strong rounded-xl px-3 py-2 text-white font-mono text-sm focus:outline-none focus:border-brand"
                />
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  className="w-full py-3 rounded-xl bg-brand hover:bg-brand-strong text-brand-ink font-bold text-xs tracking-wide shadow-lg shadow-emerald-950/40 cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
