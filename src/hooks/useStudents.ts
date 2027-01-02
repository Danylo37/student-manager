import { useMemo, useCallback } from 'react';
import useAppStore from '@/store/appStore';
import type { DiscountInput, StartingPayment, Student } from '@/types';

interface StudentStats {
  total: number;
  lowBalance: number;
  negativeBalance: number;
  totalBalance: number;
}

interface UseStudentsReturn {
  students: Student[];
  studentsLoading: boolean;
  studentsError: string | null;
  studentsSorted: Student[];
  studentsLowBalance: Student[];
  studentsNegativeBalance: Student[];
  totalStudents: number;
  stats: StudentStats;

  loadStudents: () => Promise<void>;
  addStudent: (
    name: string,
    balance: number,
    price?: number | null,
    isTaxExempt?: boolean,
    discounts?: DiscountInput[],
    payment?: StartingPayment | null,
  ) => Promise<Student>;
  deleteStudent: (studentId: number, refundAdvance: boolean) => Promise<void>;
  updateBalance: (studentId: number, amount: number) => Promise<number>;

  getStudentById: (studentId: number) => Student | undefined;
  searchStudents: (query: string) => Student[];
}

function useStudents(): UseStudentsReturn {
  const students = useAppStore((state) => state.students);
  const studentsLoading = useAppStore((state) => state.studentsLoading);
  const studentsError = useAppStore((state) => state.studentsError);

  const loadStudents = useAppStore((state) => state.loadStudents);
  const addStudent = useAppStore((state) => state.addStudent);
  const deleteStudent = useAppStore((state) => state.deleteStudent);
  const updateBalance = useAppStore((state) => state.updateBalance);

  const getStudentById = useCallback(
    (studentId: number): Student | undefined => {
      return students.find((s) => s.id === studentId);
    },
    [students],
  );

  const searchStudents = useCallback(
    (query: string): Student[] => {
      if (!query || query.trim() === '') {
        return students;
      }

      const lowerQuery = query.toLowerCase().trim();
      return students.filter((student) => student.name.toLowerCase().includes(lowerQuery));
    },
    [students],
  );

  const studentsSorted = useMemo((): Student[] => {
    return [...students].sort((a, b) => a.name.localeCompare(b.name, 'uk'));
  }, [students]);

  const studentsLowBalance = useMemo((): Student[] => {
    return students.filter((s) => s.balance < 3);
  }, [students]);

  const studentsNegativeBalance = useMemo((): Student[] => {
    return students.filter((s) => s.balance < 0);
  }, [students]);

  const totalStudents = students.length;

  const stats = useMemo((): StudentStats => {
    return {
      total: students.length,
      lowBalance: studentsLowBalance.length,
      negativeBalance: studentsNegativeBalance.length,
      totalBalance: students.reduce((sum, s) => sum + s.balance, 0),
    };
  }, [students, studentsLowBalance, studentsNegativeBalance]);

  return {
    students,
    studentsLoading,
    studentsError,
    studentsSorted,
    studentsLowBalance,
    studentsNegativeBalance,
    totalStudents,
    stats,

    loadStudents,
    addStudent,
    deleteStudent,
    updateBalance,

    getStudentById,
    searchStudents,
  };
}

export default useStudents;
